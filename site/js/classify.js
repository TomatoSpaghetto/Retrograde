import { mapOf, attackers, colorOf, other, sideOf } from './chess-util.js';

export const CLASSES = {
  brilliant: { name: 'Brilliant', glyph: '!!', key: true, about: 'A sound piece sacrifice: the best move (or nearly), when you weren\'t already winning without it.' },
  great: { name: 'Great', glyph: '!', key: true, about: 'A critical move: the only one that keeps the result, or one that turns the game.' },
  tricky: { name: 'Tricky', glyph: '!?', key: true, about: 'Not quite the best, but a sacrifice or threat that leaves the opponent one good answer.' },
  best: { name: 'Best', glyph: '★', key: false, about: 'Stockfish\'s choice.' },
  excellent: { name: 'Excellent', glyph: '✓', key: false, about: 'Almost as good as the best move.' },
  good: { name: 'Good', glyph: '✓', key: false, about: 'A decent move, but not the best.' },
  book: { name: 'Book', glyph: '≡', key: false, about: 'A known opening move.' },
  forced: { name: 'Forced', glyph: '→', key: false, about: 'The only legal move.' },
  inaccuracy: { name: 'Inaccuracy', glyph: '?!', key: true, about: 'A weaker move: it gives away a little.' },
  mistake: { name: 'Mistake', glyph: '?', key: true, about: 'A bad move that worsens the position.' },
  miss: { name: 'Miss', glyph: '✕', key: true, about: 'The opponent had just slipped, and this move let the chance to win go.' },
  blunder: { name: 'Blunder', glyph: '??', key: true, about: 'A very bad move that loses material or the game.' },
};

export const TABLE_ORDER = ['brilliant', 'great', 'tricky', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'miss', 'blunder'];
export const ERRORS = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);

const SEE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const value = (p) => SEE_VALUE[p.toLowerCase()];

function leastValuable(map, sq, color) {
  let best = null;
  for (const s of attackers(map, sq, color)) {
    const p = map.get(s);
    if (!best || value(p) < value(map.get(best))) best = s;
  }
  if (best && map.get(best).toLowerCase() === 'k') {
    const after = new Map(map);
    after.set(sq, after.get(best));
    after.delete(best);
    if (attackers(after, sq, other(color)).length) return null;
  }
  return best;
}

export function see(map, sq, side) {
  const victim = map.get(sq);
  if (!victim) return 0;
  const m = new Map(map);
  let a = leastValuable(m, sq, side);
  if (!a) return 0;
  const gain = [value(victim)];
  let d = 0;
  let turn = side;
  while (a) {
    const piece = m.get(a);
    m.delete(a);
    m.set(sq, piece);
    d++;
    gain[d] = value(piece) - gain[d - 1];
    turn = other(turn);
    a = leastValuable(m, sq, turn);
  }
  while (--d > 0) gain[d - 1] = -Math.max(-gain[d - 1], gain[d]);
  return gain[0];
}

export function sacrifice(fenBefore, u, fenAfter, legalAfter = null) {
  const before = mapOf(fenBefore), after = mapOf(fenAfter);
  const mover = sideOf(fenBefore), opp = other(mover);
  const to = u.slice(2, 4);
  const moved = before.get(u.slice(0, 2));
  let taken = before.get(to);
  if (!taken && moved?.toLowerCase() === 'p' && u[0] !== u[2]) taken = 'p';
  const gained = taken ? value(taken) : 0;
  const theirKing = [...after].find(([, p]) => p === (opp === 'w' ? 'K' : 'k'))?.[0];
  const checkers = theirKing ? attackers(after, theirKing, mover) : [];
  let worst = null;
  for (const [sq, p] of after) {
    if (colorOf(p) !== mover) continue;
    const t = p.toLowerCase();
    if (t === 'k' || t === 'p') continue;
    if (legalAfter ? !legalAfter.some((m) => m.slice(2, 4) === sq) : checkers.length && !checkers.includes(sq)) continue;
    const lost = see(after, sq, opp);
    if (lost <= 0) continue;
    const net = gained - lost;
    if (net >= 0 || (worst && net >= worst.net)) continue;
    const already = sq !== to && before.get(sq) === p && see(before, sq, opp) >= -net;
    worst = { sq, piece: t, net, already, quiet: !gained && !checkers.length };
  }
  return worst;
}

const band = (ep) => (ep < 0.3 ? 0 : ep > 0.7 ? 2 : 1);

export const TUNING = { net: -1, maxLoss: 0.05, minAfter: 0.45, maxAlt: 0.95, maxBefore: 0.98, quietHanging: false, strong: { elo: 2000, maxAlt: 0.9, net: -2 }, weak: { elo: 1200, maxLoss: 0.065 } };

export function classifyMove(x, T = TUNING) {
  const { u, best, epBefore, epAfter, epSecond, legal, book, recapture, prevLoss, sac, oppBest, oppSecond, threat, freeGain = 0, inCheck = false, elo = 0, mates = false } = x;
  if (T.strong && elo >= T.strong.elo) T = { ...T, ...T.strong, strong: null, weak: null };
  else if (T.weak && elo && elo < T.weak.elo) T = { ...T, ...T.weak, strong: null, weak: null };
  if (legal === 1) return 'forced';
  const isBest = u === best || mates;
  const loss = isBest ? 0 : Math.max(0, epBefore - epAfter);
  if (book && loss <= 0.05) return 'book';
  let base = isBest ? 'best' : loss <= 0.02 ? 'excellent' : loss <= 0.05 ? 'good' : loss <= 0.1 ? 'inaccuracy' : loss <= 0.2 ? 'mistake' : 'blunder';
  const alt = isBest ? epSecond : epBefore;
  const real = sac && sac.net <= T.net && (T.quietHanging || !(sac.already && sac.quiet));
  if (real && loss <= T.maxLoss && epAfter >= T.minAfter && (alt == null || alt < T.maxAlt) && epBefore < T.maxBefore) return 'brilliant';
  const obvious = recapture || freeGain >= 2 || (inCheck && legal <= 3);
  if (base === 'best' && !obvious && epSecond != null && epBefore >= 0.05 && epBefore <= 0.97) {
    const gap = epBefore - epSecond;
    if (gap >= 0.25 || (gap >= 0.12 && band(epBefore) > band(epSecond))) return 'great';
  }
  if ((base === 'mistake' || base === 'blunder') && prevLoss >= 0.1 && epBefore >= 0.7 && epAfter < 0.7 && loss >= prevLoss / 2 && epAfter >= epBefore - prevLoss - 0.2) return 'miss';
  if ((base === 'good' || base === 'inaccuracy') && !recapture && (sac || threat) && oppBest != null && oppSecond != null && oppBest - oppSecond >= 0.25 && epAfter >= 0.3) return 'tricky';
  return base;
}
