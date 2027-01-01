const BASE = 'https://explorer.lichess.org';

async function get(url, { signal, timeoutMs = 10000, accept }, read) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const stop = () => ctl.abort();
  signal?.addEventListener('abort', stop);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { Accept: accept } });
    return { res, body: res.ok && read ? await read(res) : null };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

function failure(err, status) {
  if (status === 401 || status === 403) return 'the lichess database now asks for a lichess sign-in';
  if (status === 429) return 'lichess asked us to slow down; try again in a minute';
  if (status) return `the lichess database answered ${status}`;
  if (err?.name === 'AbortError') return 'the lichess database did not answer in time';
  return 'the lichess database could not be reached from this page';
}

export async function masterGames(fen, { signal, max = 8 } = {}) {
  let res, j;
  try {
    ({ res, body: j } = await get(`${BASE}/masters?fen=${encodeURIComponent(fen)}&moves=0&topGames=${max}`, { signal, accept: 'application/json' }, (r) => r.json()));
  } catch (err) {
    return { error: failure(err) };
  }
  if (!res.ok) return { error: failure(null, res.status) };
  if (!j || typeof j !== 'object') return { error: 'the lichess database sent something unreadable' };
  const games = (j.topGames || []).map((g) => ({
    id: g.id,
    white: g.white?.name || '?', whiteElo: g.white?.rating || null,
    black: g.black?.name || '?', blackElo: g.black?.rating || null,
    year: g.year || null, month: g.month || null, winner: g.winner || null,
  }));
  return { games, total: (j.white || 0) + (j.draws || 0) + (j.black || 0) };
}

export async function masterPgn(id, { signal } = {}) {
  try {
    const { res, body } = await get(`${BASE}/masters/pgn/${encodeURIComponent(id)}`, { signal, accept: 'application/x-chess-pgn' }, (r) => r.text());
    return res.ok ? body : null;
  } catch {
    return null;
  }
}
