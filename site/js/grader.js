// Grades whole games with Stockfish: per-move accuracy (lichess formula), per-side accuracy,
// and blunder / mistake / inaccuracy counts. Evaluations are cached by position, so games
// that share moves (transpositions, common openings) cost far less to grade.
import { Engine, winPct, moveAccuracy } from './engine.js';

const key = (fen) => fen.split(' ').slice(0, 4).join(' ');

export class Grader {
  constructor() {
    this.engine = new Engine('grader');
    this.cache = new Map();
    this.nodes = 40000;
    this.generation = 0;
    this.chain = Promise.resolve();
  }

  cancelAll() { this.generation++; this.engine.stop(); }

  async evalFen(fen, gen) {
    const k = key(fen) + '|' + this.nodes;
    if (this.cache.has(k)) return this.cache.get(k);
    if (gen !== this.generation) throw new Error('cancelled');
    const ev = await this.engine.evaluate(fen, this.nodes);
    this.cache.set(k, ev);
    return ev;
  }

  /**
   * Grades one game. positions = [startFen, fenAfterMove1, ...]. Calls onStep(done, total).
   * Queued so only one game is graded at a time; cancelAll() drops queued work.
   */
  grade(positions, onStep) {
    const gen = this.generation;
    const run = async () => {
      if (gen !== this.generation) throw new Error('cancelled');
      const evals = [];
      for (let i = 0; i < positions.length; i++) {
        evals.push(await this.evalFen(positions[i], gen));
        onStep?.(i + 1, positions.length);
      }
      return summarize(positions, evals);
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }
}

export function summarize(positions, evals) {
  const per = [];
  const side = { w: [], b: [] };
  let blunders = 0, mistakes = 0, inaccuracies = 0;
  for (let i = 0; i + 1 < positions.length; i++) {
    const mover = positions[i].split(' ')[1] === 'b' ? 'b' : 'w';
    const wb = winPct(evals[i]), wa = winPct(evals[i + 1]);
    const before = mover === 'w' ? wb : 100 - wb;
    const after = mover === 'w' ? wa : 100 - wa;
    const drop = Math.max(0, before - after);
    const acc = moveAccuracy(before, after);
    let tag = null;
    if (drop >= 30) { tag = 'blunder'; blunders++; }
    else if (drop >= 20) { tag = 'mistake'; mistakes++; }
    else if (drop >= 10) { tag = 'inaccuracy'; inaccuracies++; }
    per.push({ acc, drop, tag, mover });
    side[mover].push(acc);
  }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const all = per.map((p) => p.acc);
  return {
    accuracy: mean(all),
    white: mean(side.w),
    black: mean(side.b),
    blunders, mistakes, inaccuracies,
    per,
    evals,
  };
}
