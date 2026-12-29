const CLOUD = 'https://lichess.org/api/cloud-eval';
const TABLEBASE = 'https://tablebase.lichess.ovh/standard';
const cache = new Map();
let pausedUntil = 0;
let inflight = null;

const remember = (k, v) => {
  if (cache.size >= 500) cache.delete(cache.keys().next().value);
  cache.set(k, v);
  return v;
};

export function pieceCount(fen) { return (fen.split(' ')[0].match(/[pnbrqk]/gi) || []).length; }

async function getJson(url, signal) {
  if (Date.now() < pausedUntil) return { status: 'paused' };
  inflight?.abort();
  const ctl = new AbortController();
  inflight = ctl;
  const stop = () => ctl.abort();
  signal?.addEventListener('abort', stop);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (r.status === 429) { pausedUntil = Date.now() + 60000; return { status: 'paused' }; }
    if (r.status === 404) return { status: 'none' };
    if (!r.ok) return { status: 'error' };
    return { status: 'ok', json: await r.json() };
  } catch (err) {
    return { status: err?.name === 'AbortError' ? 'aborted' : 'error' };
  } finally {
    signal?.removeEventListener('abort', stop);
    if (inflight === ctl) inflight = null;
  }
}

export async function cloudEval(fen, multiPv = 3, signal) {
  const key = `c|${fen.split(' ').slice(0, 4).join(' ')}|${multiPv}`;
  if (cache.has(key)) return cache.get(key);
  const r = await getJson(`${CLOUD}?fen=${encodeURIComponent(fen)}&multiPv=${multiPv}`, signal);
  if (r.status === 'none') return remember(key, null);
  if (r.status !== 'ok') return null;
  const lines = (r.json.pvs || []).map((p) => ({ pv: (p.moves || '').split(' ').filter(Boolean), cp: p.cp, mate: p.mate }));
  return remember(key, { source: 'cloud', depth: r.json.depth, knodes: r.json.knodes, lines });
}

export async function tablebase(fen, signal) {
  if (pieceCount(fen) > 7) return null;
  const key = `t|${fen.split(' ').slice(0, 4).join(' ')}`;
  if (cache.has(key)) return cache.get(key);
  const r = await getJson(`${TABLEBASE}?fen=${encodeURIComponent(fen)}`, signal);
  if (r.status === 'none') return remember(key, null);
  if (r.status !== 'ok') return null;
  const j = r.json;
  if (!j.category || j.category === 'unknown') return remember(key, null);
  return remember(key, {
    source: 'tablebase', category: j.category, dtz: j.dtz, dtm: j.dtm, checkmate: j.checkmate, stalemate: j.stalemate,
    moves: (j.moves || []).map((m) => ({ uci: m.uci, san: m.san, category: m.category, dtz: m.dtz, dtm: m.dtm })),
  });
}

export function tablebaseEval(tb, fen) {
  const white = fen.split(' ')[1] !== 'b';
  const sign = white ? 1 : -1;
  if (tb.category === 'win') return tb.dtm ? { mate: sign * Math.ceil(Math.abs(tb.dtm) / 2) } : { cp: sign * 2000 };
  if (tb.category === 'loss') return tb.dtm ? { mate: -sign * Math.max(1, Math.ceil(Math.abs(tb.dtm) / 2)) } : { cp: -sign * 2000 };
  return { cp: 0 };
}

export function tablebaseText(tb, fen) {
  const side = fen.split(' ')[1] === 'b' ? 'Black' : 'White';
  const other = side === 'White' ? 'Black' : 'White';
  const dtm = tb.dtm ? `, mate in ${Math.ceil(Math.abs(tb.dtm) / 2)}` : '';
  switch (tb.category) {
    case 'win': return `${side} wins with best play${dtm}`;
    case 'loss': return `${other} wins with best play${dtm}`;
    case 'draw': return 'Draw with best play';
    case 'cursed-win': return `${side} wins, but not within the 50-move rule`;
    case 'blessed-loss': return `${other} wins, but not within the 50-move rule`;
    case 'maybe-win': return `${side} probably wins`;
    case 'maybe-loss': return `${other} probably wins`;
    default: return '';
  }
}
