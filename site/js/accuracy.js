const CEILING = 1000;

export function winningChances(cp) {
  const c = 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;
  return Math.max(-1, Math.min(1, c));
}

export function winPercent(score) {
  if (!score) return 50;
  if (score.mate != null) return 50 + 50 * winningChances(score.mate > 0 ? CEILING : -CEILING);
  const cp = Math.max(-CEILING, Math.min(CEILING, score.cp ?? 0));
  return 50 + 50 * winningChances(cp);
}

export function moveAccuracy(before, after) {
  if (after >= before) return 100;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * (before - after)) - 3.166924740191411;
  return Math.max(0, Math.min(100, raw + 1));
}

export const negateScore = (s) => (s.mate != null ? { mate: -s.mate } : { cp: -(s.cp ?? 0) });

export function toWhite(score, sideToMove) {
  if (sideToMove !== 'w') return negateScore(score);
  return score.mate != null ? { mate: score.mate } : { cp: score.cp ?? 0 };
}

export function judgement(before, after) {
  if (before.mate == null && after.mate == null) {
    const drop = winningChances(before.cp ?? 0) - winningChances(after.cp ?? 0);
    if (drop >= 0.3) return 'blunder';
    if (drop >= 0.2) return 'mistake';
    if (drop >= 0.1) return 'inaccuracy';
    return null;
  }
  const beforeCp = before.mate == null ? before.cp ?? 0 : 0;
  const afterCp = after.mate == null ? after.cp ?? 0 : 0;
  if (before.mate == null && after.mate != null && after.mate <= 0) {
    if (beforeCp < -999) return 'inaccuracy';
    if (beforeCp < -700) return 'mistake';
    return 'blunder';
  }
  if (before.mate != null && before.mate > 0 && (after.mate == null || after.mate <= 0)) {
    if (afterCp > 999) return 'inaccuracy';
    if (afterCp > 700) return 'mistake';
    return 'blunder';
  }
  return null;
}

function stdev(xs) {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length);
}

export function gameAccuracy(whiteWin, startTurn = 'w', overrides = null) {
  const n = whiteWin.length - 1;
  if (n < 1) return { w: null, b: null };
  const size = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const windows = [];
  for (let i = 0; i < Math.min(size, whiteWin.length) - 2; i++) windows.push(whiteWin.slice(0, size));
  if (whiteWin.length <= size) windows.push(whiteWin.slice());
  else for (let i = 0; i + size <= whiteWin.length; i++) windows.push(whiteWin.slice(i, i + size));
  const weights = windows.map((w) => Math.max(0.5, Math.min(12, stdev(w))));
  const sides = { w: [], b: [] };
  for (let i = 0; i < n; i++) {
    const white = (i % 2 === 0) === (startTurn === 'w');
    const p = whiteWin[i], q = whiteWin[i + 1];
    const acc = overrides?.has(i) ? overrides.get(i) : white ? moveAccuracy(p, q) : moveAccuracy(100 - p, 100 - q);
    sides[white ? 'w' : 'b'].push([acc, weights[i]]);
  }
  const side = (list) => {
    if (!list.length) return null;
    const wsum = list.reduce((a, [, w]) => a + w, 0);
    const weighted = list.reduce((a, [v, w]) => a + v * w, 0) / wsum;
    const harmonic = list.length / list.reduce((a, [v]) => a + 1 / Math.max(1, v), 0);
    return (weighted + harmonic) / 2;
  };
  return { w: side(sides.w), b: side(sides.b) };
}

export function moveCost(acc) {
  return (100 - acc) / 100 + 100 / Math.max(1, acc) - 1;
}
