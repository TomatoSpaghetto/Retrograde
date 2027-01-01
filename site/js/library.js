import { parseImport, pgnHeaders, splitPgn } from './imports.js';
import { openingName } from './review.js';
import { makeZip, MAX_ENTRIES, readZip, isZip } from './zip.js';

const API = 'https://api.chess.com/pub/player/';
const PAGE = 50;
const DAY = 86400000;
const DRAWS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);
const SPEEDS = ['ultrabullet', 'bullet', 'blitz', 'rapid', 'classical', 'daily'];
const HOW = { checkmated: 'by checkmate', resigned: 'by resignation', timeout: 'on time', abandoned: 'by abandonment' };
const HOW_DRAWN = { agreed: 'by agreement', repetition: 'by repetition', stalemate: 'by stalemate', insufficient: 'by insufficient material', '50move': 'by the 50-move rule', timevsinsufficient: 'on time, against insufficient material' };
const UNREACHABLE = 'Couldn\'t reach chess.com. If you\'re offline, try again later; if this page runs inside a viewer that blocks other sites, open your own copy of the site.';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

class LibraryError extends Error {}

const fmt = (n) => n.toLocaleString();
const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const monthOf = (url) => url.split('/').slice(-2).join('/');
const monthEnd = (m) => { const [y, mo] = m.split('/').map(Number); return Date.UTC(y, mo, 1); };
const monthName = (m) => { const [y, mo] = m.split('/').map(Number); return new Date(Date.UTC(y, mo - 1, 15)).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }); };
const monthText = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
const dateText = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const nameOf = (acct) => acct.slice(acct.indexOf(':') + 1);
const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s"<>]+$/.test(u) ? u : null);

export function urlKey(u) {
  const s = String(u || '');
  const cc = /chess\.com\/(?:game\/)?(live|daily)\/(?:game\/)?(\d+)(?![\w-])/i.exec(s);
  if (cc) return `cc/${cc[1].toLowerCase()}/${cc[2]}`;
  const li = /lichess\.org\/([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?(?:[/?#]|$)/.exec(s);
  return li ? `li/${li[1]}` : null;
}

export function cleanRaw(g) {
  const num = (x) => (x === null || x === undefined || x === '' || typeof x === 'boolean' || !Number.isFinite(+x) ? null : +x);
  const str = (x) => (typeof x === 'string' ? x : x == null ? null : String(x));
  const side = (p) => (p && typeof p === 'object'
    ? { ...p, username: str(p.username) || '?', rating: num(p.rating), result: str(p.result) || 'unknown' }
    : { username: '?', rating: null, result: 'unknown' });
  const acc = g.accuracies && typeof g.accuracies === 'object' ? { white: num(g.accuracies.white), black: num(g.accuracies.black) } : null;
  return {
    ...g, url: safeUrl(g.url), uuid: typeof g.uuid === 'string' ? g.uuid : null, end_time: num(g.end_time) || 0,
    time_class: str(g.time_class), time_control: str(g.time_control), rules: (str(g.rules) || 'chess').toLowerCase(), eco: safeUrl(g.eco),
    tcn: typeof g.tcn === 'string' ? g.tcn : null, site: ['chess.com', 'lichess'].includes(g.site) ? g.site : null,
    white: side(g.white), black: side(g.black), accuracies: acc,
  };
}
const fileSafe = (s) => String(s || '').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim();

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Stopped', 'AbortError')); return; }
    const stop = () => { clearTimeout(t); reject(new DOMException('Stopped', 'AbortError')); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

function fnv(s, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
const fingerprint = (s) => { const t = s.replace(/\s+/g, ' ').trim(); return fnv(t, 0x811c9dc5) + fnv(t, 0x9e3779b9); };

function headersOf(pgn) {
  const cut = pgn.search(/\n\s*\n/);
  return pgnHeaders(cut > 0 ? pgn.slice(0, cut) : pgn);
}

function countPlies(pgn) {
  let body = pgn.replace(/^\[.*\]\s*$/gm, ' ').replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  for (let prev = ''; prev !== body;) { prev = body; body = body.replace(/\([^()]*\)/g, ' '); }
  body = body.replace(/\$\d+/g, ' ').replace(/\d+\.(\.\.)?/g, ' ');
  return body.split(/\s+/).filter((t) => /^[a-hKQRBNO]/.test(t)).length;
}

function speedOf(tc, site) {
  if (!tc || tc === '-' || tc === '?') return null;
  if (tc.includes('/')) return 'daily';
  const [base, inc = 0] = tc.split('+').map(Number);
  if (!Number.isFinite(base)) return null;
  const t = base + 40 * (inc || 0);
  if (site === 'lichess') return t < 30 ? 'ultrabullet' : t < 180 ? 'bullet' : t < 480 ? 'blitz' : t < 1500 ? 'rapid' : 'classical';
  return t < 180 ? 'bullet' : t < 600 ? 'blitz' : 'rapid';
}

function rawFromPgn(pgn) {
  if (!/\d\.|\b[a-h][1-8]\b/.test(pgn.replace(/^\[.*\]\s*$/gm, ''))) return null;
  const h = headersOf(pgn);
  const day = (h.UTCDate || h.EndDate || h.Date || '').replace(/\./g, '-');
  const time = /^\d\d:\d\d(:\d\d)?$/.test(h.UTCTime || h.EndTime || '') ? (h.UTCTime || h.EndTime) : '12:00:00';
  const end = /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(`${day}T${time.length === 5 ? time + ':00' : time}Z`) : NaN;
  const term = (h.Termination || '').toLowerCase();
  const how = /time|flag/.test(term) ? 'timeout' : /checkmate|mate/.test(term) ? 'checkmated' : /resign/.test(term) ? 'resigned' : /abandon/.test(term) ? 'abandoned' : 'lose';
  const drawn = /repetition/.test(term) ? 'repetition' : /stalemate/.test(term) ? 'stalemate' : /insufficient/.test(term) ? (/time/.test(term) ? 'timevsinsufficient' : 'insufficient') : /50|fifty/.test(term) ? '50move' : 'agreed';
  const r = h.Result;
  const site = /lichess\.org/i.test(h.Site || '') ? 'lichess' : /chess\.com/i.test(`${h.Site || ''} ${h.Link || ''}`) ? 'chess.com' : null;
  const url = safeUrl(h.Link) || safeUrl(h.Site);
  const v = (h.Variant || 'Standard').toLowerCase().replace(/\s+/g, '');
  const elo = (x) => (/^\d+$/.test(x || '') ? +x : null);
  return {
    url, pgn: pgn.trim(), time_control: h.TimeControl || null, end_time: Number.isFinite(end) ? Math.round(end / 1000) : 0,
    rated: !/casual|unrated/i.test(h.Event || ''), uuid: site === 'chess.com' ? (UUID.exec(h.Link || '') || [null])[0] : null,
    time_class: speedOf(h.TimeControl, site), rules: v === 'standard' || v === 'fromposition' ? 'chess' : v, eco: h.ECOUrl || null, site,
    white: { username: h.White || '?', rating: elo(h.WhiteElo), result: r === '1-0' ? 'win' : r === '0-1' ? how : r === '1/2-1/2' ? drawn : 'unknown' },
    black: { username: h.Black || '?', rating: elo(h.BlackElo), result: r === '0-1' ? 'win' : r === '1-0' ? how : r === '1/2-1/2' ? drawn : 'unknown' },
  };
}

function openStore() {
  return new Promise((resolve) => {
    let req;
    try { req = indexedDB.open('retrograde-games', 2); } catch { resolve(null); return; }
    req.onupgradeneeded = (e) => {
      const d = req.result;
      if (e.oldVersion < 1) {
        d.createObjectStore('games', { keyPath: 'id' }).createIndex('acct', 'acct');
        d.createObjectStore('months', { keyPath: 'key' });
        d.createObjectStore('accounts', { keyPath: 'acct' });
      }
      if (e.oldVersion < 2) {
        d.createObjectStore('reviews', { keyPath: 'id' }).createIndex('acct', 'acct');
        d.createObjectStore('evals', { keyPath: 'id' }).createIndex('acct', 'acct');
      }
    };
    let wait = null;
    req.onsuccess = () => {
      clearTimeout(wait);
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => { clearTimeout(wait); resolve(null); };
    req.onblocked = () => { clearTimeout(wait); wait = setTimeout(() => resolve(null), 8000); };
  });
}

function makeStore(db) {
  const mem = { games: new Map(), months: new Map(), accounts: new Map(), reviews: new Map(), evals: new Map() };
  const keyOf = { games: 'id', months: 'key', accounts: 'acct', reviews: 'id', evals: 'id' };
  const indexed = new Set(['games', 'reviews', 'evals']);
  const done = (t) => new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = (e) => reject(e?.target?.error || t.error || new Error('The browser refused to store the games.'));
    t.onabort = (e) => reject(t.error || e?.target?.error || new Error('The browser refused to store the games.'));
  });
  return {
    lasting: !!db,
    all(name, acct = null) {
      if (!db) return Promise.resolve([...mem[name].values()].filter((x) => acct == null || x.acct === acct));
      return new Promise((resolve, reject) => {
        const s = db.transaction(name, 'readonly').objectStore(name);
        const r = acct != null && indexed.has(name) ? s.index('acct').getAll(acct) : s.getAll();
        r.onsuccess = () => resolve(acct != null && !indexed.has(name) ? r.result.filter((x) => x.acct === acct) : r.result);
        r.onerror = () => reject(r.error);
      });
    },
    get(name, key) {
      if (!db) return Promise.resolve(mem[name].get(key) || null);
      return new Promise((resolve, reject) => {
        const r = db.transaction(name, 'readonly').objectStore(name).get(key);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => reject(r.error);
      });
    },
    async put(rows) {
      const names = Object.keys(rows).filter((k) => rows[k]?.length);
      if (!names.length) return;
      if (!db) { for (const n of names) for (const x of rows[n]) mem[n].set(x[keyOf[n]], x); return; }
      const t = db.transaction(names, 'readwrite');
      for (const n of names) { const s = t.objectStore(n); for (const x of rows[n]) s.put(x); }
      await done(t);
    },
    async remove(names, keys) {
      if (!keys.length) return;
      if (!db) { for (const n of names) for (const k of keys) mem[n].delete(k); return; }
      const t = db.transaction(names, 'readwrite');
      for (const n of names) { const st = t.objectStore(n); for (const k of keys) st.delete(k); }
      await done(t);
    },
    async drop(acct) {
      if (!db) { for (const n of Object.keys(mem)) for (const [k, x] of mem[n]) if (x.acct === acct) mem[n].delete(k); return; }
      const t = db.transaction(['games', 'months', 'accounts', 'reviews', 'evals'], 'readwrite');
      for (const name of indexed) {
        const st = t.objectStore(name);
        const cur = st.index('acct').openKeyCursor(IDBKeyRange.only(acct));
        cur.onsuccess = () => { const c = cur.result; if (c) { st.delete(c.primaryKey); c.continue(); } };
      }
      const mc = t.objectStore('months').openCursor();
      mc.onsuccess = () => { const c = mc.result; if (c) { if (c.value.acct === acct) c.delete(); c.continue(); } };
      t.objectStore('accounts').delete(acct);
      await done(t);
    },
  };
}

export function createLibrary(ctx) {
  const { $, esc, board, info } = ctx;
  const L = {
    store: null, ready: null, byId: new Map(), byUrl: new Map(), list: [], accounts: new Map(), job: null, persisted: null, zipping: false, confirm: null,
    shown: PAGE, sel: null, parsed: null, ply: 0, oldFirst: false,
    filter: { acct: '', cls: '', res: '', color: '', year: '', q: '' },
  };

  function ready() {
    if (!L.ready) L.ready = (async () => {
      L.store = makeStore(await openStore());
      try {
        const [games, accounts] = await Promise.all([L.store.all('games'), L.store.all('accounts')]);
        for (const a of accounts) L.accounts.set(a.acct, a);
        add(games);
        await mergeDuplicates();
      } catch {}
      try { L.persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null; } catch { L.persisted = null; }
    })();
    return L.ready;
  }

  function entry(row) {
    const g = row.raw;
    if (!g || typeof g.pgn !== 'string' || !g.pgn.trim()) return null;
    const me = nameOf(row.acct);
    const color = (g.white?.username || '').toLowerCase() === me ? 'w' : (g.black?.username || '').toLowerCase() === me ? 'b' : null;
    const mine = color === 'w' ? g.white : color === 'b' ? g.black : null;
    const theirs = color === 'w' ? g.black : color === 'b' ? g.white : null;
    const res = !mine || mine.result === 'unknown' ? null : mine.result === 'win' ? 'win' : DRAWS.has(mine.result) ? 'draw' : 'loss';
    const h = headersOf(g.pgn);
    const opening = openingName({ ...h, ECOUrl: h.ECOUrl || g.eco || '' });
    return {
      id: row.id, acct: row.acct, end: row.end || 0, raw: g, color, res, mine, theirs, opening,
      cls: g.time_class || null, rules: g.rules || 'chess',
      acc: mine && g.accuracies ? g.accuracies[color === 'w' ? 'white' : 'black'] ?? null : null,
      plies: g.tcn ? Math.floor(g.tcn.length / 2) : countPlies(g.pgn),
      year: row.end ? new Date(row.end).getFullYear() : null,
      text: `${g.white?.username || ''} ${g.black?.username || ''} ${opening || ''}`.toLowerCase(),
    };
  }

  async function mergeDuplicates() {
    const best = new Map(), gone = [];
    for (const e of L.byId.values()) {
      const k = urlKey(e.raw.url);
      if (!k) continue;
      const key = `${e.acct}|${k}`;
      const other = best.get(key);
      if (!other) { best.set(key, e); continue; }
      const swap = !!e.raw.uuid && !other.raw.uuid;
      gone.push(swap ? other.id : e.id);
      if (swap) best.set(key, e);
    }
    if (!gone.length) return;
    for (const id of gone) L.byId.delete(id);
    L.list = [...L.byId.values()].sort((a, b) => b.end - a.end);
    L.byUrl = new Map();
    for (const e of L.list) { const k = urlKey(e.raw.url); if (k && !L.byUrl.has(k)) L.byUrl.set(k, e.id); }
    try { await L.store.remove(['games', 'reviews', 'evals'], gone); } catch {}
  }

  function add(rows) {
    let fresh = 0;
    for (const r of rows) {
      const e = entry(r);
      if (!e) continue;
      if (!L.byId.has(e.id)) fresh++;
      L.byId.set(e.id, e);
      const k = urlKey(e.raw.url);
      if (k && !L.byUrl.has(k)) L.byUrl.set(k, e.id);
    }
    L.list = [...L.byId.values()].sort((a, b) => b.end - a.end);
    return fresh;
  }

  const gamesIn = (acct) => L.list.filter((e) => e.acct === acct);
  const typedName = () => {
    const p = parseImport($('libUser').value.trim());
    return p?.site === 'chesscom' && p.kind === 'user' ? p.username : null;
  };

  async function getJson(url, signal) {
    for (let tries = 0; ; tries++) {
      let r = null, failed = false;
      try { r = await fetch(url, { signal, cache: 'no-cache', headers: { Accept: 'application/json' } }); } catch (err) {
        if (err?.name === 'AbortError') throw err;
        failed = true;
      }
      if (r?.ok) {
        try { return await r.json(); } catch (err) { if (err?.name === 'AbortError') throw err; failed = true; }
      } else if (r && (r.status === 404 || r.status === 410)) return null;
      else if (r && r.status !== 429 && r.status < 500) throw new LibraryError(`chess.com answered ${r.status}.`);
      if (tries >= (failed ? 2 : 6)) throw new LibraryError(failed ? UNREACHABLE : r.status === 429 ? 'chess.com kept asking to slow down.' : `chess.com answered ${r.status}.`);
      const after = +(r?.headers.get('Retry-After') || 0);
      const wait = Math.min(60, after > 0 ? after : 2 ** tries) * 1000;
      if (L.job) { L.job.wait = { secs: Math.round(wait / 1000), slow: r?.status === 429 }; renderJob(); }
      await sleep(wait, signal);
      if (L.job) L.job.wait = null;
    }
  }

  function keep() {
    try {
      if (L.persisted || !navigator.storage?.persist) return;
      navigator.storage.persist().then((ok) => { L.persisted = ok; }).catch(() => {});
    } catch {}
  }

  async function save(text) {
    await ready();
    if (L.job) return;
    const p = parseImport(String(text || '').trim());
    const name = p?.site === 'chesscom' && p.kind === 'user' ? p.username : null;
    const note = $('libNote');
    if (!name) { note.className = 'field-note warn'; note.textContent = 'Type a chess.com username, or paste a link to a chess.com profile.'; return; }
    const acct = 'chess.com:' + name.toLowerCase();
    const prev = L.accounts.get(acct);
    const job = { acct, name, ctl: new AbortController(), done: 0, total: 0, months: 0, games: 0, fresh: 0, month: null, wait: null, update: !!prev?.complete };
    L.job = job;
    keep();
    renderControls();
    renderJob();
    let rec = null;
    try {
      const list = await getJson(`${API}${encodeURIComponent(name.toLowerCase())}/games/archives`, job.ctl.signal);
      if (!list) { const e = new LibraryError(`chess.com has no player called “${name}”.`); e.final = true; throw e; }
      ctx.rememberName(name);
      const urls = (list.archives || []).filter((u) => typeof u === 'string' && /\/\d{4}\/\d{2}$/.test(u));
      if (!urls.length && !prev) { const e = new LibraryError(`${name} has no games on chess.com yet.`); e.final = true; throw e; }
      const have = new Map((await L.store.all('months', acct)).map((m) => [m.month, m]));
      const todo = urls.filter((u) => !have.get(monthOf(u))?.final).reverse();
      job.months = urls.length;
      job.total = todo.length;
      rec = { ...(prev || {}), acct, site: 'chess.com', name: prev?.name || name, months: urls.length, at: Date.now(), complete: false };
      await L.store.put({ accounts: [rec] });
      L.accounts.set(acct, rec);
      renderAll();
      for (const u of todo) {
        const m = monthOf(u);
        job.month = m;
        renderJob();
        const data = await getJson(u, job.ctl.signal);
        const now = Date.now();
        const rows = (data?.games || []).filter((g) => g && typeof g.pgn === 'string' && (g.uuid || g.url)).map((g) => {
          const raw = cleanRaw(g);
          const known = L.byUrl.get(urlKey(raw.url));
          return { id: known && known.startsWith(acct + '|') ? known : `${acct}|${raw.uuid || raw.url}`, acct, end: (raw.end_time || 0) * 1000, raw };
        });
        await L.store.put({ games: rows, months: [{ key: `${acct}|${m}`, acct, month: m, count: rows.length, at: now, final: !!data && now > monthEnd(m) + DAY }] });
        job.fresh += add(rows);
        job.games += rows.length;
        job.done++;
        changed();
        const named = rows.map((r) => [r.raw.white?.username, r.raw.black?.username]).flat().find((x) => x && x.toLowerCase() === name.toLowerCase());
        if (named && named !== rec.name) { rec.name = named; await L.store.put({ accounts: [rec] }); }
        renderJob();
        renderAll();
      }
      rec.complete = true;
      rec.at = Date.now();
      await L.store.put({ accounts: [rec] });
      L.job = null;
      const total = gamesIn(acct).length;
      note.className = 'field-note good';
      if (job.update) note.textContent = job.fresh ? `Added ${plural(job.fresh, 'new game')}. ${rec.name} now has ${plural(total, 'saved game')}.` : `Up to date: no new games since the last save (${plural(total, 'saved game')}).`;
      else note.textContent = `Saved ${plural(total, 'game')} from ${plural(urls.length, 'month')}. Download a copy as well (a zip or a PGN file), so they're safe outside this browser.${L.store.lasting ? '' : ' This browser won\'t let the site keep them after the page closes, so download them now.'}`;
    } catch (err) {
      L.job = null;
      const stopped = err?.name === 'AbortError';
      const part = job.done ? ` ${plural(job.done, 'month')} of ${fmt(job.total)} were saved this time (${plural(job.games, 'game')}).` : '';
      note.className = stopped ? 'field-note' : 'field-note bad';
      if (stopped) note.textContent = `Stopped.${part} Press Resume to carry on.`;
      else if (err instanceof LibraryError) note.textContent = `${err.message}${err.final ? '' : `${part} Press Resume to try again.`}`;
      else note.textContent = `The browser couldn't store the games (${err?.message || err}).${part} Download what's saved, free some space, then press Resume.`;
    }
    renderAll();
  }

  function renderJob() {
    const j = L.job;
    if (!j) return;
    const note = $('libNote');
    note.className = 'field-note';
    if (j.wait) note.textContent = `${j.wait.slow ? 'chess.com asked to slow down' : 'chess.com didn\'t answer'}; carrying on in ${j.wait.secs} s…`;
    else if (!j.months) note.textContent = `Asking chess.com for ${j.name}'s game archive…`;
    else if (!j.total) note.textContent = 'Checking for new games…';
    else if (j.done >= j.total) note.textContent = `Saved ${plural(j.total, 'month')} · ${plural(j.games, 'game')}; finishing…`;
    else note.textContent = `Saving ${monthName(j.month)} (${fmt(j.done + 1)} of ${plural(j.total, 'month')}) · ${plural(j.games, 'game')} so far`;
    $('libBar').firstElementChild.style.width = `${j.total ? Math.round((100 * j.done) / j.total) : 0}%`;
  }

  function renderControls() {
    const name = typedName();
    const a = name ? L.accounts.get('chess.com:' + name.toLowerCase()) : null;
    const go = $('libGo');
    go.textContent = !a ? 'Save all games' : a.complete ? 'Update' : 'Resume';
    go.disabled = !!L.job;
    $('libStop').hidden = !L.job;
    $('libBar').hidden = !L.job;
  }

  function renderAccounts() {
    const accts = [...L.accounts.values()].filter((a) => gamesIn(a.acct).length || (L.job && L.job.acct === a.acct)).sort((a, b) => a.name.localeCompare(b.name));
    $('libAccounts').innerHTML = accts.map((a) => {
      const games = gamesIn(a.acct);
      const dated = games.filter((g) => g.end > 0);
      const range = dated.length ? ` · ${monthText(dated[dated.length - 1].end)} to ${monthText(dated[0].end)}` : '';
      const state = L.job?.acct === a.acct ? 'saving now' : a.complete ? `saved ${dateText(a.at)}` : 'not finished: press Resume';
      const k = esc(a.acct);
      if (L.confirm === a.acct) return `<div class="lib-acct"><div><b>${esc(a.name)}</b> <span class="muted small">${esc(a.site || '')}</span></div>
        <p class="field-note warn">Remove ${esc(a.name)}'s ${plural(games.length, 'saved game')} from this browser? Download a copy first if you want to keep them.</p>
        <div class="row"><button data-lib="drop-yes" data-acct="${k}">Remove them</button><button data-lib="drop-no" data-acct="${k}">Keep them</button></div></div>`;
      return `<div class="lib-acct"><div><b>${esc(a.name)}</b> <span class="muted small">${esc(a.site || '')}</span></div>
        <p class="field-note">${plural(games.length, 'game')}${range} · ${state}</p>
        <div class="row lib-acts-row"><button class="primary" data-lib="many" data-acct="${k}"${games.length ? '' : ' disabled'}>Find my mistakes</button><span class="btn-group" role="group" aria-label="Download"><span class="muted small">Download</span><button data-lib="zip" data-acct="${k}"${games.length && !L.zipping ? '' : ' disabled'} aria-label="Download zip">Zip</button><button data-lib="pgn" data-acct="${k}"${games.length ? '' : ' disabled'} aria-label="Download PGN">PGN</button><button data-lib="json" data-acct="${k}"${games.length ? '' : ' disabled'} aria-label="Download backup">Backup</button></span><button class="quiet push" data-lib="drop" data-acct="${k}"${L.job?.acct === a.acct ? ' disabled' : ''}>Remove</button></div></div>`;
    }).join('');
  }

  function setOptions(sel, opts, all) {
    const v = sel.value;
    const html = `<option value="">${esc(all)}</option>` + opts.map(([val, text]) => `<option value="${esc(val)}">${esc(text)}</option>`).join('');
    if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
    sel.value = opts.some(([val]) => val === v) ? v : '';
    return sel.value;
  }

  function syncFilterBtn() {
    const f = L.filter;
    const n = ['acct', 'cls', 'res', 'color', 'year'].filter((k) => f[k]).length + (L.oldFirst ? 1 : 0);
    $('libFilterBtn').textContent = n ? `Filters · ${n}` : 'Filters';
  }

  function syncFilters() {
    const box = $('libFilters');
    const accts = [...new Set(L.list.map((e) => e.acct))];
    const acctSel = box.querySelector('[data-lf="acct"]');
    acctSel.hidden = accts.length < 2;
    L.filter.acct = setOptions(acctSel, accts.map((a) => [a, `${L.accounts.get(a)?.name || nameOf(a)} (${L.accounts.get(a)?.site || a.split(':')[0]})`]), 'All accounts');
    const speeds = [...new Set(L.list.map((e) => e.cls).filter(Boolean))].sort((a, b) => SPEEDS.indexOf(a) - SPEEDS.indexOf(b));
    L.filter.cls = setOptions(box.querySelector('[data-lf="cls"]'), speeds.map((s) => [s, cap(s)]), 'All speeds');
    const years = [...new Set(L.list.map((e) => e.year).filter(Boolean))].sort((a, b) => b - a);
    L.filter.year = setOptions(box.querySelector('[data-lf="year"]'), years.map((y) => [String(y), String(y)]), 'All years');
    syncFilterBtn();
  }

  function filtered() {
    const f = L.filter, q = f.q.trim().toLowerCase();
    const out = L.list.filter((e) => (!f.acct || e.acct === f.acct) && (!f.cls || e.cls === f.cls) && (!f.res || e.res === f.res)
      && (!f.color || e.color === f.color) && (!f.year || String(e.year) === f.year) && (!q || e.text.includes(q)));
    return L.oldFirst ? out.reverse() : out;
  }

  function howText(e) {
    if (e.res === 'win') return HOW[e.theirs?.result] || '';
    if (e.res === 'loss') return HOW[e.mine?.result] || '';
    if (e.res === 'draw') return HOW_DRAWN[e.mine?.result] || '';
    return '';
  }

  function resultLine(e) {
    const how = howText(e);
    if (e.res) return `${{ win: 'Won', loss: 'Lost', draw: 'Drawn' }[e.res]}${how ? ' ' + how : ''}`;
    const r = headersOf(e.raw.pgn).Result;
    return r && r !== '*' ? r : '';
  }

  function rowHtml(e) {
    const g = e.raw;
    const who = e.color
      ? `vs ${esc(e.theirs?.username || '?')}${e.theirs?.rating ? ` <span class="muted">(${esc(String(e.theirs.rating))})</span>` : ''}`
      : `${esc(g.white?.username || 'White')} – ${esc(g.black?.username || 'Black')}`;
    const bits = [e.cls ? cap(e.cls) : null, dateText(e.end), e.color ? (e.color === 'w' ? 'as White' : 'as Black') : null, e.opening,
      e.plies ? plural(Math.ceil(e.plies / 2), 'move') : null, e.acc != null ? `accuracy ${(+e.acc).toFixed(1)}` : null, e.rules !== 'chess' ? cap(e.rules) : null].filter(Boolean);
    const sel = L.sel === e.id;
    const res = e.res ? { win: 'Won', loss: 'Lost', draw: 'Drawn' }[e.res] : resultLine(e);
    const how = e.res ? howText(e) : '';
    const badge = e.res ? `<b class="lib-res ${e.res}" title="${res}"><span aria-hidden="true">${{ win: 'W', loss: 'L', draw: 'D' }[e.res]}</span><span class="sr-only">${res}</span></b>` : `<b class="lib-res">${esc(res)}</b>`;
    const sub = bits.filter((b) => b !== dateText(e.end));
    if (how) sub.splice(Math.min(sub.length, 4), 0, how);
    return `<li class="lib-row${sel ? ' sel' : ''}"><button class="lib-main" data-lib-pick="${esc(e.id)}" aria-expanded="${sel}"><span class="lib-line">${badge}<span class="who">${who}</span><span class="when">${esc(dateText(e.end))}</span></span><span class="sub">${esc(sub.join(' · '))}</span></button>${sel ? actsHtml(e) : ''}</li>`;
  }

  function actsHtml(e) {
    const url = safeUrl(e.raw.url);
    const where = url && /lichess\.org/.test(url) ? 'lichess' : 'chess.com';
    const std = e.rules === 'chess' && L.parsed;
    return `<div class="lib-acts row">${std ? '<button class="primary" data-lib="review">Review</button><button data-lib="setup">Open in Set up</button>' : `<span class="muted small">${e.rules === 'chess' ? 'This game\'s moves couldn\'t be read.' : 'Only standard chess games can be reviewed here.'}</span>`}<button data-lib="copy">Copy PGN</button>${url ? `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">On ${where}</a>` : ''}</div>`;
  }

  function renderList() {
    const all = L.list;
    $('libBrowse').hidden = !all.length;
    if (!all.length) { $('libList').innerHTML = ''; $('libMore').innerHTML = ''; return; }
    syncFilters();
    const list = filtered();
    const won = list.filter((e) => e.res === 'win').length, drew = list.filter((e) => e.res === 'draw').length, lost = list.filter((e) => e.res === 'loss').length;
    const scored = won + drew + lost;
    $('libSummary').textContent = `${list.length === all.length ? plural(all.length, 'game') : `${fmt(list.length)} of ${plural(all.length, 'game')}`}${scored ? ` · won ${fmt(won)}, drew ${fmt(drew)}, lost ${fmt(lost)} (${Math.round((100 * (won + drew / 2)) / scored)}%)` : ''}`;
    $('libList').innerHTML = list.slice(0, L.shown).map(rowHtml).join('');
    const more = list.length - L.shown;
    $('libMore').innerHTML = (more > 0 ? `<button data-lib="more">Show ${fmt(Math.min(PAGE, more))} more</button>` : '')
      + (list.length && list.length < all.length ? `<button data-lib="pgn-these">Download these ${fmt(list.length)} as PGN</button><button data-lib="zip-these">as a zip</button>` : '');
  }

  function renderAll() {
    renderControls();
    renderAccounts();
    renderList();
  }

  const ordered = (list) => list.slice().sort((a, b) => (L.oldFirst ? a.end - b.end : b.end - a.end));
  const pgnText = (list) => list.map((e) => e.raw.pgn.trim()).join('\n\n') + '\n';
  const two = (n) => String(n).padStart(2, '0');

  function gameFile(e) {
    const d = new Date(e.end || 0);
    const day = e.end ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` : 'undated';
    const g = e.raw;
    const side = (p, name) => `${p?.username && p.username !== '?' ? p.username : name}${p?.rating ? ' ' + p.rating : ''}`;
    const r = headersOf(g.pgn).Result;
    const result = e.res ? { win: 'Won', loss: 'Lost', draw: 'Drawn' }[e.res] : r === '1-0' ? 'White won' : r === '0-1' ? 'Black won' : r === '1/2-1/2' ? 'Draw' : '';
    return fileSafe(`${day} ${side(g.white, 'White')} vs ${side(g.black, 'Black')}${result ? ' - ' + result : ''}`);
  }

  function download(name, data, type) {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.hidden = true;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  const label = (acct) => { const a = L.accounts.get(acct); return fileSafe(`${a?.name || nameOf(acct)} ${a?.site || ''}`) || 'Saved'; };

  function downloadPgn(acct) {
    const games = ordered(gamesIn(acct));
    if (!games.length) return;
    download(`${label(acct)} games.pgn`, pgnText(games), 'application/x-chess-pgn');
    ctx.toast(`Downloading ${plural(games.length, 'game')} as PGN, ${L.oldFirst ? 'oldest' : 'newest'} first`);
  }

  async function downloadZip(list, base, btn) {
    const games = ordered(list);
    if (!games.length || L.zipping) return;
    if (games.length + 2 > MAX_ENTRIES) { ctx.toast(`That's too many games for one zip; download them as a PGN file instead.`); return; }
    L.zipping = true;
    if (btn) btn.disabled = true;
    ctx.toast(`Making a zip of ${plural(games.length, 'game')}…`);
    try {
      const width = Math.max(4, String(games.length).length);
      const top = new Date(games[0].end || Date.now());
      const files = [
        { name: `${base} all games.pgn`, data: pgnText(games), date: top },
        { name: 'Games/', date: top },
        ...games.map((e, i) => ({ name: `Games/${String(i + 1).padStart(width, '0')} ${gameFile(e)}.pgn`, data: e.raw.pgn.trim() + '\n', date: new Date(e.end || 0) })),
      ];
      const blob = await makeZip(files);
      download(`${base} games.zip`, blob, 'application/zip');
      ctx.toast(`Downloading ${plural(games.length, 'game')} as a zip, ${L.oldFirst ? 'oldest' : 'newest'} first`);
    } catch (err) {
      ctx.toast(`Couldn't make the zip: ${err?.message || err}`);
    } finally {
      L.zipping = false;
      if (btn) btn.disabled = false;
    }
  }

  function downloadBackup(acct) {
    const a = L.accounts.get(acct);
    const games = gamesIn(acct).slice().sort((x, y) => x.end - y.end).map((e) => e.raw);
    if (!games.length) return;
    const body = { format: 'retrograde-games', version: 1, site: a?.site || acct.split(':')[0], name: a?.name || nameOf(acct), exported: new Date().toISOString(), games };
    download(`${label(acct)} backup.json`, JSON.stringify(body), 'application/json');
    ctx.toast(`Downloading a backup of ${plural(games.length, 'game')}`);
  }

  function filteredBase(list) {
    const one = L.filter.acct || (new Set(list.map((e) => e.acct)).size === 1 ? list[0].acct : null);
    return `${one ? label(one) : 'Saved'} filtered`;
  }

  function downloadThese(zip, btn) {
    const list = filtered();
    if (!list.length) return;
    if (zip) { downloadZip(list, filteredBase(list), btn); return; }
    download(`${filteredBase(list)} games.pgn`, pgnText(ordered(list)), 'application/x-chess-pgn');
    ctx.toast(`Downloading ${plural(list.length, 'game')} as PGN`);
  }

  async function drop(acct) {
    const a = L.accounts.get(acct);
    L.confirm = null;
    try { await L.store.drop(acct); } catch (err) { ctx.toast(`Couldn't remove them: ${err?.message || err}`); return; }
    for (const [id, e] of L.byId) if (e.acct === acct) L.byId.delete(id);
    L.list = [...L.byId.values()].sort((x, y) => y.end - x.end);
    L.accounts.delete(acct);
    if (L.sel && !L.byId.has(L.sel)) { L.sel = null; L.parsed = null; }
    changed();
    $('libNote').className = 'field-note';
    $('libNote').textContent = `Removed ${a?.name || nameOf(acct)}'s saved games.`;
    renderAll();
    ctx.render();
  }

  function readFile(text) {
    const t = text.replace(/^\uFEFF/, '').trim();
    if (/^\{/.test(t) || /^\[\s*[{\]]/.test(t)) {
      const j = JSON.parse(t);
      const games = (Array.isArray(j) ? j : Array.isArray(j?.games) ? j.games : []).filter((g) => g && typeof g === 'object' && typeof g.pgn === 'string').map(cleanRaw);
      const ours = j?.format === 'retrograde-games';
      return { site: ours ? j.site : null, name: ours ? j.name : null, games };
    }
    return { site: null, name: null, games: splitPgn(t).map(rawFromPgn).filter(Boolean) };
  }

  function guessOwner(games, site) {
    const counts = new Map();
    for (const g of games) for (const p of [g.white?.username, g.black?.username]) {
      if (!p || p === '?') continue;
      const k = p.toLowerCase();
      const c = counts.get(k) || { n: 0, name: p };
      c.n++;
      counts.set(k, c);
    }
    const known = new Set([...L.accounts.keys()].filter((a) => a.startsWith(site + ':')).map(nameOf));
    const mine = new Set(ctx.myNames().map((x) => x.toLowerCase()));
    const ranked = [...counts.entries()].sort((a, b) => (known.has(b[0]) - known.has(a[0])) || (mine.has(b[0]) - mine.has(a[0])) || b[1].n - a[1].n);
    return ranked[0]?.[1].name || 'Unknown player';
  }

  async function readFiles(files) {
    const groups = [], pool = [], skipped = [];
    const take = (text, name) => {
      try {
        const got = readFile(text);
        if (!got.games.length) return;
        if (got.name) groups.push(got); else for (const g of got.games) pool.push(g);
      } catch (err) { skipped.push(`${name} (${err?.message || err})`); }
    };
    for (const f of files) {
      const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
      if (isZip(head) || /\.zip$/i.test(f.name || '')) {
        let entries = [];
        try { entries = await readZip(f); } catch (err) { skipped.push(`${f.name} (${err?.message || err})`); continue; }
        for (const z of entries) {
          if (!/\.(pgn|json|txt)$/i.test(z.name) || z.encrypted) { if (z.encrypted) skipped.push(z.name); continue; }
          try { take(await z.text(), z.name); } catch (err) { skipped.push(`${z.name} (${err?.message || err})`); }
        }
      } else take(await f.text(), f.name);
    }
    const bySite = new Map();
    for (const g of pool) {
      const s = g.site || (/lichess\.org/.test(g.url || '') ? 'lichess' : /chess\.com/.test(g.url || '') ? 'chess.com' : 'file');
      if (!bySite.has(s)) bySite.set(s, []);
      bySite.get(s).push(g);
    }
    for (const [site, games] of bySite) groups.push({ site, name: guessOwner(games, site), games });
    return { groups, skipped };
  }

  async function addFiles(files) {
    await ready();
    const note = $('libNote');
    let seen = 0, fresh = 0;
    const owners = new Map();
    try {
      const { groups, skipped } = await readFiles(files);
      for (const got of groups) {
        const site = got.site || 'file';
        const name = got.name || guessOwner(got.games, site);
        const acct = `${site}:${name.toLowerCase()}`;
        const inBatch = new Set();
        const rows = [];
        for (const g of got.games) {
          const k = urlKey(g.url);
          const known = k && L.byUrl.get(k);
          const id = known && known.startsWith(acct + '|') ? known : `${acct}|${g.uuid || g.url || 'h' + fingerprint(g.pgn)}`;
          if (inBatch.has(id)) continue;
          inBatch.add(id);
          if (known && known === id && L.byId.get(id)?.raw?.uuid && !g.uuid) { seen++; continue; }
          rows.push({ id, acct, end: (g.end_time || 0) * 1000, raw: g });
        }
        const rec = L.accounts.get(acct) || { acct, site, name, months: null, at: Date.now(), complete: true, fromFile: true };
        await L.store.put({ games: rows, accounts: [rec] });
        L.accounts.set(acct, rec);
        const n = add(rows);
        fresh += n;
        seen += rows.length;
        const o = owners.get(acct) || { acct, name: rec.name, seen: 0, fresh: 0 };
        o.seen += rows.length;
        o.fresh += n;
        owners.set(acct, o);
      }
      note.className = seen ? 'field-note good' : 'field-note warn';
      note.textContent = seen ? `Read ${plural(seen, 'game')} (${fmt(fresh)} new) for ${[...owners.values()].map((o) => o.name).join(', ')}.${skipped.length ? ` Skipped ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? ` and ${fmt(skipped.length - 3)} more` : ''}.` : ''}` : `No games found${skipped.length ? ` (skipped ${skipped.slice(0, 3).join(', ')})` : ''}. Pick a PGN file, a zip of PGN files, or a backup downloaded from here.`;
      renderAll();
      if (seen) changed();
      return { seen, fresh, owners: [...owners.values()], skipped };
    } catch (err) {
      note.className = 'field-note bad';
      note.textContent = `Couldn't read that file: ${err?.message || err}`;
      renderAll();
      return { seen, fresh, owners: [...owners.values()], error: err?.message || String(err) };
    }
  }

  const listeners = [];
  const changed = () => { for (const f of listeners) { try { f(); } catch {} } };

  function pick(id) {
    if (L.sel === id) { L.sel = null; L.parsed = null; } else {
      const e = L.byId.get(id);
      if (!e) return;
      L.sel = id;
      const r = e.rules === 'chess' ? ctx.parseGame(e.raw.pgn) : null;
      L.parsed = r?.ok && r.moves?.length ? r : null;
      L.ply = L.parsed ? L.parsed.moves.length : 0;
      if (e.color) ctx.setOrientation(e.color === 'b' ? 'black' : 'white');
    }
    renderList();
    const b = [...$('libList').querySelectorAll('[data-lib-pick]')].find((x) => x.dataset.libPick === id);
    b?.focus({ preventScroll: true });
    ctx.render();
    const e = L.sel ? L.byId.get(L.sel) : null;
    if (e) {
      const res = e.res ? { win: 'Won', loss: 'Lost', draw: 'Drawn' }[e.res] : '';
      const opp = e.color ? `vs ${e.theirs?.username || '?'}` : `${e.raw.white?.username || 'White'} – ${e.raw.black?.username || 'Black'}`;
      ctx.showBoard?.({ title: [res, opp].filter(Boolean).join(' '), actions: L.parsed ? [{ label: 'Review', primary: true, run: () => ctx.openGame(e.raw, 'review') }] : [] });
    }
  }

  function moveText(P, ply) {
    const parts = P.start_fen.split(' ');
    const k = ply - 1 + (parts[1] === 'b' ? 1 : 0);
    return `${+(parts[5] || 1) + Math.floor(k / 2)}${k % 2 ? '…' : '.'} ${P.moves[ply - 1].s}`;
  }

  function renderBoard() {
    board.mode = 'view';
    board.setLegal(null);
    board.setMarks({});
    const e = L.sel ? L.byId.get(L.sel) : null;
    const P = e ? L.parsed : null;
    if (!P) {
      board.setFen(ctx.startFen);
      board.root?.classList.add('idle');
      ctx.status(L.list.length ? 'Pick a game to see it here' : 'Saved games show up here');
      return;
    }
    const m = L.ply ? P.moves[L.ply - 1] : null;
    const fen = m ? m.fen : P.start_fen;
    board.setFen(fen, { lastMove: m ? [m.u.slice(0, 2), m.u.slice(2, 4)] : null, check: info(fen).check });
    ctx.showNavs();
    const n = P.moves.length;
    ctx.status(L.ply === 0 ? 'Starting position' : L.ply === n ? `${moveText(P, n)} · ${resultLine(e) || 'final position'}` : `After ${moveText(P, L.ply)}`);
  }

  function nav(where) {
    const P = L.sel ? L.parsed : null;
    if (!P) return false;
    const n = P.moves.length;
    L.ply = Math.max(0, Math.min(n, { first: 0, prev: L.ply - 1, next: L.ply + 1, last: n }[where]));
    ctx.render();
    return true;
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); ctx.toast('PGN copied'); return; } catch {}
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); ctx.toast('PGN copied'); } catch { ctx.toast('Couldn\'t copy the PGN'); }
    ta.remove();
  }

  async function gamesOf(name) {
    await ready();
    const n = String(name || '').trim().toLowerCase();
    const mine = L.list.filter((e) => nameOf(e.acct) === n);
    const sites = new Set(mine.map((e) => e.acct));
    const use = sites.has('chess.com:' + n) ? mine.filter((e) => e.acct === 'chess.com:' + n) : mine;
    return use.map((e) => e.raw).sort((a, b) => (a.end_time || 0) - (b.end_time || 0));
  }

  async function onShow() {
    if (!$('libUser').value) $('libUser').value = ctx.myNames()[0] || '';
    renderControls();
    await ready();
    renderAll();
    ctx.render();
  }

  function bind() {
    $('libGo').addEventListener('click', () => save($('libUser').value));
    $('libUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') save($('libUser').value); });
    $('libUser').addEventListener('input', renderControls);
    $('libStop').addEventListener('click', () => L.job?.ctl.abort());
    $('libFile').addEventListener('change', (e) => {
      const files = [...(e.target.files || [])];
      e.target.value = '';
      if (files.length) addFiles(files);
    });
    let t = null;
    $('libFilterBtn').addEventListener('click', () => {
      const open = $('libFilters').toggleAttribute('data-open');
      $('libFilterBtn').setAttribute('aria-expanded', String(open));
    });
    $('libFilters').addEventListener('input', (e) => {
      const k = e.target.dataset.lf;
      if (!k) return;
      if (k === 'order') L.oldFirst = e.target.value === 'old';
      else L.filter[k] = e.target.value;
      syncFilterBtn();
      L.shown = PAGE;
      clearTimeout(t);
      t = setTimeout(renderList, k === 'q' ? 150 : 0);
    });
    $('libList').addEventListener('click', (ev) => {
      const p = ev.target.closest('[data-lib-pick]');
      if (p) { pick(p.dataset.libPick); return; }
      const b = ev.target.closest('[data-lib]');
      const e = L.sel ? L.byId.get(L.sel) : null;
      if (!b || !e) return;
      if (b.dataset.lib === 'review') ctx.openGame(e.raw, 'review');
      else if (b.dataset.lib === 'setup') ctx.openGame(e.raw, 'setup');
      else if (b.dataset.lib === 'copy') copy(e.raw.pgn);
    });
    $('libMore').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-lib]');
      if (!b) return;
      if (b.dataset.lib === 'more') { L.shown += PAGE; renderList(); }
      else if (b.dataset.lib === 'pgn-these') downloadThese(false);
      else if (b.dataset.lib === 'zip-these') downloadThese(true, b);
    });
    $('libAccounts').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-lib]');
      if (!b || b.disabled) return;
      const acct = b.dataset.acct;
      if (b.dataset.lib === 'drop') {
        L.confirm = acct;
        renderAccounts();
        $('libAccounts').querySelector('[data-lib="drop-no"]')?.focus({ preventScroll: true });
      } else if (b.dataset.lib === 'drop-no') { L.confirm = null; renderAccounts(); }
      else if (b.dataset.lib === 'drop-yes') drop(acct);
      else if (b.dataset.lib === 'many') ctx.openMany(acct);
      else if (b.dataset.lib === 'zip') downloadZip(gamesIn(acct), label(acct), b);
      else if (b.dataset.lib === 'pgn') downloadPgn(acct);
      else if (b.dataset.lib === 'json') downloadBackup(acct);
    });
  }

  async function accountList() {
    await ready();
    const counts = new Map();
    for (const e of L.list) counts.set(e.acct, (counts.get(e.acct) || 0) + 1);
    return [...L.accounts.values()].filter((a) => counts.get(a.acct)).map((a) => ({ acct: a.acct, name: a.name, site: a.site, games: counts.get(a.acct) }))
      .sort((a, b) => b.games - a.games);
  }

  async function entriesOf(acct) {
    await ready();
    return gamesIn(acct);
  }

  async function reviewsOf(acct) {
    await ready();
    try { return await L.store.all('reviews', acct); } catch { return []; }
  }

  async function putReviews(reviews, evals = []) {
    await ready();
    await L.store.put({ reviews, evals });
  }

  async function evalsOf(id) {
    await ready();
    try { return (await L.store.get('evals', id))?.ev || null; } catch { return null; }
  }

  return {
    bind, onShow, renderBoard, nav, gamesOf, ready, state: L,
    accountList, entriesOf, reviewsOf, putReviews, evalsOf, addFiles, onChange: (f) => listeners.push(f), lasting: () => !!L.store?.lasting,
  };
}
