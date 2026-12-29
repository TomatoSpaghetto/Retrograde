import { Engine } from './engine.js';
import { winningChances } from './accuracy.js';
import { engineSettings } from './settings.js';

let engine = null;
function judgeEngine() {
  if (!engine) engine = new Engine('judge', () => ({ net: engineSettings().searchNet, threads: 1, hash: 32 }));
  return engine;
}

export function chances(score) {
  if (!score) return 0;
  if (score.mate != null) return score.mate > 0 ? 1 : -1;
  return winningChances(score.cp ?? 0);
}

export async function scoreOf(fen, opts = {}) {
  return (await lineOf(fen, opts)).score;
}

export async function lineOf(fen, { nodes = 150000, over = null } = {}) {
  if (over?.kind === 'checkmate') return { score: { mate: -1 }, pv: [], best: null };
  if (over) return { score: { cp: 0 }, pv: [], best: null };
  const e = judgeEngine();
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 8000 + nodes / 20); });
  let r;
  try {
    r = await Promise.race([e.go(fen, { nodes, keep: true, relative: true }), late]);
  } catch (err) {
    if (err?.message === 'timeout') { console.warn('move check timed out; restarting its engine'); e.terminate(); }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (r.stopped) throw new Error('cancelled');
  const l = r.lines[0];
  if (!l || (l.cp == null && l.mate == null)) throw new Error('Stockfish returned no score');
  return { score: l.mate != null ? { mate: l.mate } : { cp: l.cp }, pv: l.pv || (r.best ? [r.best] : []), best: r.best || l.pv?.[0] || null };
}

export async function linesOf(fen, { nodes = 300000, multipv = 4 } = {}) {
  const e = judgeEngine();
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 10000 + nodes / 15); });
  let r;
  try {
    r = await Promise.race([e.go(fen, { nodes, multipv, keep: true, relative: true }), late]);
  } catch (err) {
    if (err?.message === 'timeout') { console.warn('line check timed out; restarting its engine'); e.terminate(); }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (r.stopped) throw new Error('cancelled');
  return r.lines.filter((l) => l.cp != null || l.mate != null).map((l) => ({ score: l.mate != null ? { mate: l.mate } : { cp: l.cp }, pv: l.pv || [] }));
}

export async function compareMove({ after, overAfter = null, best, nodes }) {
  const l = await lineOf(after, { nodes, over: overAfter });
  const s = l.score;
  const mine = s.mate != null ? { mate: -s.mate } : { cp: -s.cp };
  return { score: mine, drop: Math.max(0, chances(best) - chances(mine)), reply: l.pv };
}

export function stopJudge() { engine?.stop(); }
