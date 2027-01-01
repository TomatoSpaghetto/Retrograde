import { MATES } from './mates.js';
const HF = 'https://datasets-server.huggingface.co';
const DS = 'dataset=Lichess%2Fchess-puzzles&config=default&split=train';
const ROWS = 6217718;
const KEY = 'retrograde.puzzles.v1';

export const THEMES = [
  ['mateIn1', 'Mate in 1', 'Deliver checkmate in one move.'],
  ['mateIn2', 'Mate in 2', 'Force checkmate in two moves.'],
  ['mateIn3', 'Mate in 3', 'Force checkmate in three moves.'],
  ['backRankMate', 'Back-rank mate', 'Mate a king trapped on its own back rank by its own pawns.'],
  ['smotheredMate', 'Smothered mate', 'A knight mates a king hemmed in by its own pieces.'],
  ['fork', 'Fork', 'One piece attacks two or more at once.'],
  ['pin', 'Pin', 'A piece can\'t move without exposing something worth more behind it.'],
  ['skewer', 'Skewer', 'Attack a valuable piece so that, when it moves, the one behind it falls.'],
  ['discoveredAttack', 'Discovered attack', 'Move one piece out of the way to unleash an attack by another.'],
  ['doubleCheck', 'Double check', 'Check with two pieces at once: only a king move helps.'],
  ['hangingPiece', 'Hanging piece', 'Take a piece that isn\'t defended enough.'],
  ['trappedPiece', 'Trapped piece', 'Win a piece that has nowhere safe to go.'],
  ['deflection', 'Deflection', 'Lure a defender away from what it guards.'],
  ['attraction', 'Attraction', 'Force a piece (often the king) onto a square where it can be hit.'],
  ['sacrifice', 'Sacrifice', 'Give up material for a bigger gain.'],
  ['promotion', 'Promotion', 'Push a pawn through to become a queen (or more).'],
  ['advancedPawn', 'Advanced pawn', 'Use a pawn close to promoting.'],
  ['quietMove', 'Quiet move', 'The winning move is neither a check nor a capture.'],
  ['intermezzo', 'In-between move', 'Insert a forcing move before the expected reply.'],
  ['defensiveMove', 'Defensive move', 'Find the move that holds the position.'],
  ['endgame', 'Endgame', 'Tactics with few pieces left.'],
  ['rookEndgame', 'Rook endgame', 'Puzzles from rook endings.'],
  ['pawnEndgame', 'Pawn endgame', 'Kings and pawns only.'],
  ['opening', 'Opening', 'Tactics from the first moves of the game.'],
];

export const MATE_THEMES = Object.values(MATES).filter((m) => m.theme && !THEMES.some((t) => t[0] === m.theme)).map((m) => [m.theme, m.name, m.about]);
export const themeInfo = (k) => THEMES.find((t) => t[0] === k) || MATE_THEMES.find((t) => t[0] === k) || null;
const themeSet = new Set([...THEMES, ...MATE_THEMES].map((t) => t[0]));
export const themeName = (k) => {
  const known = themeInfo(k)?.[1];
  if (known) return known;
  const words = k.replace(/([A-Z])/g, ' $1').replace(/(\d+)/g, ' $1').toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

class PuzzleError extends Error {}

async function getJson(url, signal, ms = 9000) {
  const host = new URL(url).hostname;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  const stop = () => ctl.abort();
  signal?.addEventListener('abort', stop);
  let r;
  try {
    r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (r.status === 429) throw new PuzzleError(`${host} asked to slow down. Try again in a minute.`);
    if (!r.ok) throw new PuzzleError(`${host} answered ${r.status}.`);
    return await r.json();
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err instanceof PuzzleError) throw err;
    if (err?.name === 'AbortError') throw new PuzzleError(`${host} didn't answer in time.`);
    throw new PuzzleError(`Couldn't reach ${host}. If you're offline, try again later; if this page runs inside a viewer that blocks other sites, open your own copy of the site.`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

function fromDataset(row) {
  const moves = String(row.Moves || '').split(' ').filter(Boolean);
  return {
    id: row.PuzzleId, fen: row.FEN, moves, rating: row.Rating, rd: row.RatingDeviation,
    popularity: row.Popularity, plays: row.NbPlays, themes: row.Themes || [], openings: row.OpeningTags || [],
    game: row.GameId ? `https://lichess.org/${String(row.GameId).replace(/^game\//, '')}` : null, kind: 'lichess',
  };
}

const LICHESS_BATCH = 'https://lichess.org/api/puzzle/batch/';
const LEVELS = [['easiest', 830], ['easier', 1040], ['normal', 1460], ['harder', 1890], ['hardest', 1950]];
let lichessQueue = Promise.resolve();

function lichessBatch(theme, rating, parse, signal) {
  const level = LEVELS.reduce((a, b) => (Math.abs(b[1] - rating) < Math.abs(a[1] - rating) ? b : a));
  const run = async () => {
    const j = await getJson(`${LICHESS_BATCH}${encodeURIComponent(theme)}?nb=50&difficulty=${level[0]}`, signal);
    const out = [];
    for (const x of j.puzzles || []) {
      const g = parse(x.game?.pgn || '');
      const pz = x.puzzle;
      if (!g || !g.moves.length || !pz?.solution?.length) continue;
      const last = g.moves[g.moves.length - 1];
      const pre = g.moves.slice(-13, -1);
      out.push({
        id: pz.id, fen: g.moves.length > 1 ? g.moves[g.moves.length - 2].fen : g.start_fen, moves: [last.u, ...pz.solution],
        rating: pz.rating, rd: 80, popularity: null, plays: pz.plays, themes: pz.themes || [], openings: [],
        game: x.game?.id ? `https://lichess.org/${x.game.id}#${(pz.initialPly ?? g.moves.length - 1) + 1}` : null, kind: 'lichess',
        pre, preStart: g.moves.length > 13 ? g.moves[g.moves.length - 14].fen : g.start_fen,
        players: x.game?.players?.map((p) => ({ name: p.name, color: p.color, rating: p.rating })) || null,
      });
    }
    return out;
  };
  const p = lichessQueue.then(run, run);
  lichessQueue = p.catch(() => {});
  return p;
}

export async function lichessPuzzles({ rating, theme = 'mix', parse, signal }) {
  return (await lichessBatch(theme, rating, parse, signal)).filter((p) => p.fen && p.moves.length >= 2);
}

async function datasetSample(pages, signal) {
  const offs = Array.from({ length: pages }, () => Math.floor(Math.random() * (ROWS - 100)));
  const all = await Promise.allSettled(offs.map((o) => getJson(`${HF}/rows?${DS}&offset=${o}&length=100`, signal, 7000)));
  const ok = all.filter((r) => r.status === 'fulfilled');
  if (!ok.length) throw all[0].reason;
  return ok.flatMap((r) => (r.value.rows || []).map((x) => fromDataset(x.row)));
}

async function datasetTheme(theme, signal) {
  const q = `query=${encodeURIComponent(theme)}`;
  const first = await getJson(`${HF}/search?${DS}&${q}&offset=0&length=100`, signal, 12000);
  const n = first.num_rows_total || 0;
  let rows = first.rows || [];
  if (n > 200) {
    const off = Math.floor(Math.random() * (n - 100));
    rows = (await getJson(`${HF}/search?${DS}&${q}&offset=${off}&length=100`, signal, 12000)).rows || rows;
  }
  return rows.map((x) => fromDataset(x.row)).filter((p) => p.themes.includes(theme));
}

const near = (list, lo, hi) => list.filter((p) => p.rating >= lo && p.rating <= hi);
const nearest = (list, mid, n) => list.slice().sort((a, b) => Math.abs(a.rating - mid) - Math.abs(b.rating - mid)).slice(0, n);

export async function fetchPuzzles({ min, max, theme = null, parse = null, signal } = {}) {
  if (theme && !themeSet.has(theme) && !/^[A-Za-z]+$/.test(theme)) throw new PuzzleError('Unknown theme.');
  const mid = (min + max) / 2;
  const good = (p) => p.fen && p.moves.length >= 2;
  let fromLichess = [];
  let lastErr = null;
  if (parse) {
    try {
      fromLichess = (await lichessBatch(theme || 'mix', mid, parse, signal)).filter(good);
      const hit = near(fromLichess, min - 60, max + 60);
      if (hit.length >= 6 || (theme && fromLichess.length)) return shuffle(hit.length >= 6 ? hit : fromLichess);
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
    }
  }
  try {
    if (theme) {
      const rows = (await datasetTheme(theme, signal)).filter(good);
      const hit = near(rows, min, max);
      return shuffle(hit.length >= 6 ? hit : nearest(rows, mid, 12));
    }
    const rows = (await datasetSample(3, signal)).filter((p) => good(p) && (p.popularity ?? 100) >= 40);
    let hit = near(rows, min, max);
    if (hit.length < 4) hit = near(rows, min - (max - min), max + (max - min));
    if (hit.length >= 3) return shuffle(hit);
    if (fromLichess.length) return shuffle(nearest(fromLichess, mid, 12));
    return shuffle(nearest(rows, mid, 8));
  } catch (err) {
    if (signal?.aborted) throw err;
    if (fromLichess.length) return shuffle(nearest(fromLichess, mid, 12));
    throw lastErr || err;
  }
}

function shuffle(rows) {
  for (let i = rows.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [rows[i], rows[k]] = [rows[k], rows[i]]; }
  return rows;
}

const SCALE = 173.7178;
export function glicko2(me, opp, score, tau = 0.75) {
  const mu = (me.r - 1500) / SCALE, phi = me.rd / SCALE, sigma = me.vol;
  const muJ = (opp.r - 1500) / SCALE, phiJ = (opp.rd || 80) / SCALE;
  const g = 1 / Math.sqrt(1 + (3 * phiJ * phiJ) / (Math.PI * Math.PI));
  const E = 1 / (1 + Math.exp(-g * (mu - muJ)));
  const v = 1 / (g * g * E * (1 - E));
  const delta = v * g * (score - E);
  const a = Math.log(sigma * sigma);
  const f = (x) => (Math.exp(x) * (delta * delta - phi * phi - v - Math.exp(x))) / (2 * (phi * phi + v + Math.exp(x)) ** 2) - (x - a) / (tau * tau);
  let A = a, B;
  if (delta * delta > phi * phi + v) B = Math.log(delta * delta - phi * phi - v);
  else { let k = 1; while (f(a - k * tau) < 0 && k < 100) k++; B = a - k * tau; }
  let fA = f(A), fB = f(B);
  for (let i = 0; i < 100 && Math.abs(B - A) > 1e-6; i++) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else fA /= 2;
    B = C; fB = fC;
  }
  const vol = Math.exp(A / 2);
  const phiStar = Math.sqrt(phi * phi + vol * vol);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muNew = mu + phiNew * phiNew * g * (score - E);
  const r = Math.max(me.r - 80, Math.min(me.r + 80, muNew * SCALE + 1500));
  return { r, rd: Math.max(45, Math.min(350, phiNew * SCALE)), vol: Math.min(0.1, vol) };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return {
      rating: s.rating && Number.isFinite(s.rating.r) ? s.rating : { r: 1500, rd: 200, vol: 0.06 },
      history: Array.isArray(s.history) ? s.history.slice(-400) : [],
      cards: Array.isArray(s.cards) ? s.cards : [],
      seen: Array.isArray(s.seen) ? s.seen.slice(-2000) : [],
      lessons: s.lessons && typeof s.lessons === 'object' ? s.lessons : {},
    };
  } catch {
    return { rating: { r: 1500, rd: 200, vol: 0.06 }, history: [], cards: [], seen: [], lessons: {} };
  }
}
let state = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
}
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === KEY) state = load(); });

export function puzzleState() { return state; }

export function recordResult(p, solved) {
  const before = state.rating.r;
  state.rating = glicko2(state.rating, { r: p.rating, rd: p.rd }, solved ? 1 : 0);
  state.history.push({ id: p.id, rating: p.rating, solved, after: Math.round(state.rating.r), at: Date.now(), themes: p.themes.slice(0, 6) });
  state.history = state.history.slice(-400);
  save();
  return state.rating.r - before;
}

export function markSeen(id) {
  if (!state.seen.includes(id)) { state.seen.push(id); state.seen = state.seen.slice(-2000); save(); }
}
export const wasSeen = (id) => state.seen.includes(id);

const DAY = 86400000;
export function addMistakeCards(list) {
  let n = 0;
  for (const m of list) {
    const id = `${m.fen.split(' ').slice(0, 4).join(' ')}|${m.playedUci}`;
    if (state.cards.some((c) => c.id === id)) continue;
    state.cards.push({ id, ...m, added: Date.now(), due: Date.now(), interval: 0, reps: 0, lapses: 0, kind: 'mistake' });
    n++;
  }
  state.cards = state.cards.slice(-600);
  save();
  return n;
}

export function dueCards(now = Date.now()) {
  return state.cards.filter((c) => c.due <= now).sort((a, b) => a.due - b.due);
}

export function reviewCard(id, right) {
  const c = state.cards.find((x) => x.id === id);
  if (!c) return;
  c.reps++;
  if (right) {
    if (c.due > Date.now()) { save(); return; }
    c.interval = c.interval ? Math.min(120 * DAY, c.interval * 2.5) : DAY;
    c.due = Date.now() + c.interval;
  } else {
    c.lapses++;
    c.interval = 0;
    c.due = Date.now() + 10 * 60000;
  }
  save();
}

export function removeCard(id) {
  state.cards = state.cards.filter((c) => c.id !== id);
  save();
}

export function lessonProgress() { return state.lessons; }
export function setLessonProgress(id, patch) {
  state.lessons[id] = { ...(state.lessons[id] || {}), ...patch, at: Date.now() };
  save();
}

export { PuzzleError };
