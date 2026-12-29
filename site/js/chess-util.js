import { placementToMap } from './board.js';

export const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
export const sideOf = (fen) => (fen.split(' ')[1] === 'b' ? 'b' : 'w');
export const other = (c) => (c === 'w' ? 'b' : 'w');
export const colorName = (c) => (c === 'b' ? 'Black' : 'White');
export const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');
const FILES = 'abcdefgh';
const sq = (f, r) => (f >= 0 && f < 8 && r >= 0 && r < 8 ? FILES[f] + (r + 1) : null);
const fr = (s) => [s.charCodeAt(0) - 97, s.charCodeAt(1) - 49];

export function material(fen, color) {
  let n = 0;
  for (const ch of fen.split(' ')[0]) {
    const t = ch.toLowerCase();
    if (!(t in VALUE)) continue;
    if ((ch === t ? 'b' : 'w') === color) n += VALUE[t];
  }
  return n;
}

export const balance = (fen, color) => material(fen, color) - material(fen, other(color));

export function attacksFrom(map, from) {
  const p = map.get(from);
  if (!p) return [];
  const t = p.toLowerCase();
  const [f, r] = fr(from);
  const out = [];
  const ray = (df, dr) => {
    for (let k = 1; k < 8; k++) {
      const s = sq(f + df * k, r + dr * k);
      if (!s) break;
      out.push(s);
      if (map.has(s)) break;
    }
  };
  const step = (df, dr) => { const s = sq(f + df, r + dr); if (s) out.push(s); };
  if (t === 'p') { const d = colorOf(p) === 'w' ? 1 : -1; step(-1, d); step(1, d); }
  else if (t === 'n') for (const [a, b] of [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]]) step(a, b);
  else if (t === 'k') for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { if (a || b) step(a, b); }
  else {
    if (t === 'b' || t === 'q') for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) ray(a, b);
    if (t === 'r' || t === 'q') for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) ray(a, b);
  }
  return out;
}

export function attackers(map, target, color) {
  const out = [];
  for (const [s, p] of map) if (colorOf(p) === color && attacksFrom(map, s).includes(target)) out.push(s);
  return out;
}

export function targetsOf(map, from) {
  const p = map.get(from);
  if (!p) return [];
  const me = colorOf(p);
  const mine = VALUE[p.toLowerCase()] || 0;
  const out = [];
  for (const s of attacksFrom(map, from)) {
    const q = map.get(s);
    if (!q || colorOf(q) === me) continue;
    const t = q.toLowerCase();
    const v = VALUE[t];
    if (t === 'k' || v > mine || (v >= 1 && !attackers(map, s, other(me)).length)) out.push({ sq: s, piece: t });
  }
  return out;
}

export const mapOf = (fen) => placementToMap(fen);

export function nullMoveFen(fen, inCheck) {
  if (inCheck) return null;
  const p = fen.split(' ');
  if (p.length < 4) return null;
  p[1] = p[1] === 'w' ? 'b' : 'w';
  p[3] = '-';
  return p.join(' ');
}

export const pieceOn = (map, s) => { const p = map.get(s); return p ? `the ${NAME[p.toLowerCase()]} on ${s}` : `the piece on ${s}`; };

export function materialWords(n, captured = null) {
  if (captured && VALUE[captured] === n) return `a ${NAME[captured]}`;
  if (n >= 8) return 'a queen';
  if (n >= 5) return 'a rook';
  if (n === 4) return 'a piece and a pawn';
  if (n === 3) return 'a piece';
  if (n === 2) return captured === 'r' || captured === 'n' || captured === 'b' ? 'the exchange' : 'two pawns';
  return 'a pawn';
}

export function backRankWeak(fen, color) {
  const map = mapOf(fen);
  const king = [...map].find(([, p]) => p === (color === 'w' ? 'K' : 'k'))?.[0];
  if (!king) return false;
  const rank = color === 'w' ? '1' : '8';
  if (king[1] !== rank) return false;
  const [f, r] = fr(king);
  const up = color === 'w' ? 1 : -1;
  const front = [-1, 0, 1].map((d) => sq(f + d, r + up)).filter(Boolean);
  return front.every((s) => { const q = map.get(s); return q && colorOf(q) === color; });
}
