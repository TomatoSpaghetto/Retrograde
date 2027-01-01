const CHESSCOM = 'https://api.chess.com/pub/player/';
const LICHESS = 'https://lichess.org';

export function parseImport(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  let url = null;
  try { url = new URL(/^[a-z]+:\/\//i.test(t) ? t : 'https://' + t); } catch { url = null; }
  const host = url?.hostname.replace(/^www\.|^m\./, '') || '';
  if (url && host === 'chess.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const username = url.searchParams.get('username') || url.searchParams.get('member') || null;
    const id = [...parts].reverse().find((p) => /^\d{5,}$/.test(p) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(p)) || null;
    const ply = url.searchParams.has('move') ? +url.searchParams.get('move') : null;
    if (parts[0] === 'member' && parts[1]) return { site: 'chesscom', kind: 'user', username: parts[1] };
    if (id && parts.includes('game')) {
      const type = parts.includes('daily') ? 'daily' : 'live';
      return { site: 'chesscom', kind: 'game', id, type, username, ply: Number.isFinite(ply) ? ply : null };
    }
    return { site: 'chesscom', kind: 'unknown' };
  }
  if (url && host === 'lichess.org') {
    const parts = url.pathname.split('/').filter(Boolean);
    const ply = /^#\d+$/.test(url.hash) ? +url.hash.slice(1) : null;
    if (parts[0] === 'study' && parts[1]) return { site: 'lichess', kind: 'study', id: parts[1], chapter: parts[2] || null };
    if (parts[0] === '@' && parts[1]) return { site: 'lichess', kind: 'user', username: parts[1] };
    const reserved = ['analysis', 'training', 'practice', 'learn', 'streamer', 'tutorial', 'features', 'variant', 'insights', 'paste', 'editor', 'coordinate', 'tournament', 'broadcast', 'team', 'forum', 'player', 'account', 'settings', 'preferences'];
    if (parts[0] && !reserved.includes(parts[0].toLowerCase()) && /^[A-Za-z0-9]{8}([A-Za-z0-9]{4})?$/.test(parts[0])) return { site: 'lichess', kind: 'game', id: parts[0].slice(0, 8), ply };
    return { site: 'lichess', kind: 'unknown' };
  }
  if (/^[A-Za-z0-9_-]{3,25}$/.test(t)) return { site: 'chesscom', kind: 'user', username: t };
  return null;
}

export function looksLikeGameLink(text) {
  const p = parseImport(text);
  return !!p && p.kind !== 'user' && p.kind !== 'unknown' && /chess\.com|lichess\.org/i.test(text);
}

class ImportError extends Error {}

async function getJson(url, signal) {
  let r;
  try {
    r = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ImportError(blockedText(url));
  }
  if (r.status === 404) return null;
  if (r.status === 429) throw new ImportError(`${hostName(url)} asked to slow down. Try again in a minute.`);
  if (!r.ok) throw new ImportError(`${hostName(url)} answered ${r.status}.`);
  return r.json();
}

async function getText(url, signal, accept = 'application/x-chess-pgn') {
  let r;
  try {
    r = await fetch(url, { signal, headers: { Accept: accept } });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ImportError(blockedText(url));
  }
  if (r.status === 404) return null;
  if (r.status === 429) throw new ImportError(`${hostName(url)} asked to slow down. Try again in a minute.`);
  if (!r.ok) throw new ImportError(`${hostName(url)} answered ${r.status}.`);
  return r.text();
}

const hostName = (url) => (new URL(url).hostname.includes('chess.com') ? 'chess.com' : 'lichess');
const blockedText = (url) => `Couldn't reach ${hostName(url)}. If you're offline, try again later; if this page runs inside a viewer that blocks other sites, open your own copy of the site, or copy the game's PGN from ${hostName(url)} and paste it here.`;

export function pgnHeaders(pgn) {
  const h = {};
  for (const m of pgn.matchAll(/^\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm)) if (!(m[1] in h)) h[m[1]] = m[2].replace(/\\(.)/g, '$1');
  return h;
}

export function splitPgn(text) {
  const games = [];
  let cur = [], moves = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '');
    const header = /^\s*\[[A-Za-z0-9_]+\s+"/.test(line);
    if (header && moves) { games.push(cur.join('\n')); cur = []; moves = false; }
    if (!header && line.trim()) moves = true;
    cur.push(line);
  }
  games.push(cur.join('\n'));
  return games.map((g) => g.trim()).filter(Boolean);
}

export function fromChesscom(g) {
  return {
    pgn: g.pgn, site: 'chess.com', url: g.url,
    white: g.white?.username || '?', black: g.black?.username || '?',
    whiteElo: g.white?.rating ?? null, blackElo: g.black?.rating ?? null,
    result: pgnHeaders(g.pgn || '').Result || '*',
    date: g.end_time ? new Date(g.end_time * 1000) : null,
    speed: g.time_class || null, rules: g.rules || 'chess',
    accuracy: g.accuracies ? { white: g.accuracies.white ?? null, black: g.accuracies.black ?? null } : null,
    ply: null,
  };
}

function fromPgn(pgn, site, url, ply = null) {
  const h = pgnHeaders(pgn);
  const date = (h.UTCDate || h.Date || '').replace(/\./g, '-');
  return {
    pgn, site, url,
    white: h.White || '?', black: h.Black || '?',
    whiteElo: h.WhiteElo && /^\d+$/.test(h.WhiteElo) ? +h.WhiteElo : null,
    blackElo: h.BlackElo && /^\d+$/.test(h.BlackElo) ? +h.BlackElo : null,
    result: h.Result || '*', date: /^\d{4}-\d\d-\d\d$/.test(date) ? new Date(date + 'T12:00:00Z') : null,
    speed: h.ChapterName ? null : h.Event || null, rules: ['standard', 'from position'].includes((h.Variant || 'Standard').toLowerCase()) ? 'chess' : h.Variant.toLowerCase(),
    accuracy: null, ply, title: h.ChapterName || null,
  };
}

async function chesscomMonths(username, signal) {
  const a = await getJson(`${CHESSCOM}${encodeURIComponent(username.toLowerCase())}/games/archives`, signal);
  if (!a) throw new ImportError(`chess.com has no player called “${username}”.`);
  return (a.archives || []).slice().reverse();
}

async function findChesscomGame(p, username, onStatus, signal) {
  const months = await chesscomMonths(username, signal);
  const isNum = /^\d+$/.test(p.id);
  const target = isNum ? BigInt(p.id) : null;
  for (let i = 0; i < months.length && i < 60; i++) {
    const label = months[i].split('/').slice(-2).join('-');
    onStatus?.(`Looking through ${username}'s chess.com games (${label})…`);
    const m = await getJson(months[i], signal);
    const games = m?.games || [];
    const hit = games.find((g) => g.url?.endsWith('/' + p.id) || g.uuid === p.id);
    if (hit) return hit;
    if (target != null && p.type === 'live') {
      const ids = games.filter((g) => /\/game\/live\/\d+$/.test(g.url || '')).map((g) => BigInt(g.url.split('/').pop()));
      if (ids.length && ids.every((x) => x < target)) break;
    }
  }
  return null;
}

export async function chesscomHistory(username, { months = 6, onStatus, signal } = {}) {
  try {
    const list = await chesscomMonths(username, signal);
    const games = [];
    for (const month of list.slice(0, months)) {
      onStatus?.(`Getting ${username}'s games (${month.split('/').slice(-2).join('-')})…`);
      const m = await getJson(month, signal);
      games.push(...(m?.games || []));
    }
    return games.sort((a, b) => (a.end_time || 0) - (b.end_time || 0));
  } catch (err) {
    if (err instanceof ImportError || err?.name === 'AbortError') throw err;
    throw new ImportError(`Couldn't get the games: ${err?.message || err}`);
  }
}

export async function importGames(text, { username = null, onStatus, signal } = {}) {
  const p = parseImport(text);
  if (!p) throw new ImportError('That isn\'t a chess.com or lichess link, or a chess.com username.');
  if (p.kind === 'unknown') throw new ImportError(`That ${p.site === 'lichess' ? 'lichess' : 'chess.com'} link doesn't point at a game.`);
  try {
    if (p.site === 'chesscom' && p.kind === 'game') {
      const who = p.username || username;
      if (!who) return { needUsername: true, parsed: p };
      const g = await findChesscomGame(p, who, onStatus, signal);
      if (!g) throw new ImportError(`That game isn't among ${who}'s chess.com games. A game can take a few minutes to reach the archive; or the link may belong to the other player (type their username instead).`);
      const out = fromChesscom(g);
      out.ply = p.ply;
      return { games: [out] };
    }
    if (p.site === 'chesscom' && p.kind === 'user') {
      const months = await chesscomMonths(p.username, signal);
      const games = [];
      for (const month of months.slice(0, 3)) {
        onStatus?.(`Getting ${p.username}'s recent chess.com games…`);
        const m = await getJson(month, signal);
        games.push(...(m?.games || []).slice().reverse());
        if (games.length >= 40) break;
      }
      if (!games.length) throw new ImportError(`${p.username} has no games on chess.com in the last few months.`);
      return { games: games.slice(0, 60).map(fromChesscom), note: `${p.username}'s recent chess.com games` };
    }
    if (p.site === 'lichess' && p.kind === 'game') {
      onStatus?.('Getting the game from lichess…');
      const pgn = await getText(`${LICHESS}/game/export/${p.id}?clocks=true&evals=false&literate=false&opening=true`, signal);
      if (!pgn || !/^\[Event/m.test(pgn)) throw new ImportError('lichess has no game with that link.');
      return { games: [fromPgn(pgn, 'lichess', `${LICHESS}/${p.id}`, p.ply)] };
    }
    if (p.site === 'lichess' && p.kind === 'study') {
      onStatus?.('Getting the study from lichess…');
      const path = p.chapter ? `${p.id}/${p.chapter}` : p.id;
      const pgn = await getText(`${LICHESS}/api/study/${path}.pgn?clocks=false&comments=false&variations=false`, signal);
      if (!pgn) throw new ImportError('lichess has no study with that link, or it is private.');
      const games = splitPgn(pgn).map((g) => fromPgn(g, 'lichess', `${LICHESS}/study/${path}`));
      if (!games.length) throw new ImportError('That study has no chapters with moves.');
      return { games, note: games.length > 1 ? 'Chapters of the study' : null };
    }
    if (p.site === 'lichess' && p.kind === 'user') {
      throw new ImportError('lichess no longer lists a player\'s games without signing in. Open the game on lichess and paste its link.');
    }
  } catch (err) {
    if (err instanceof ImportError || err?.name === 'AbortError') throw err;
    throw new ImportError(`The import failed: ${err?.message || err}`);
  }
  throw new ImportError('That link isn\'t one this can import.');
}
