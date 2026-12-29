export const STANDARD_START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const placement = (fen) => String(fen || '').split(' ').slice(0, 4).join(' ');

export function isStandardStart(fen) {
  return !fen || placement(fen) === placement(STANDARD_START);
}

export function movesText(start, sans) {
  const parts = String(start || STANDARD_START).split(' ');
  let ply = parts[1] === 'b' ? 1 : 0;
  const base = Math.max(1, +(parts[5] || 1) || 1);
  const out = [];
  sans.forEach((s, k) => {
    const num = base + Math.floor(ply / 2);
    if (ply % 2 === 0) out.push(`${num}. ${s}`);
    else out.push(k === 0 ? `${num}... ${s}` : s);
    ply++;
  });
  return out.join(' ');
}

export function copyableMoves(start, sans) {
  const moves = movesText(start, sans);
  return isStandardStart(start) ? moves : `${start}\n${moves}`;
}
