import { Engine } from './engine.js';
import { EvalCache } from './evals.js';
import { winPercent, moveAccuracy, toWhite, negateScore, judgement, gameAccuracy } from './accuracy.js';

const sideOf = (fen) => (fen.split(' ')[1] === 'b' ? 'b' : 'w');

export class Grader {
  constructor(cache = new EvalCache(), profile = undefined) {
    this.engine = new Engine('grader', profile);
    this.cache = cache;
    this.generation = 0;
    this.gens = new Map();
    this.chain = Promise.resolve();
  }

  cancelAll() { this.generation++; this.engine.stop(); }

  cancel(owner) { this.gens.set(owner, (this.gens.get(owner) || 0) + 1); }

  grade(positions, onStep, owner = '') {
    const gen = this.generation, mine = this.gens.get(owner) || 0;
    const run = async () => {
      const evals = [];
      for (let i = 0; i < positions.length; i++) {
        if (gen !== this.generation || mine !== (this.gens.get(owner) || 0)) throw new Error('cancelled');
        evals.push(await this.cache.get(this.engine, positions[i]));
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
  const white = evals.map((e, i) => toWhite(e, sideOf(positions[i])));
  const whiteWin = white.map(winPercent);
  const per = [];
  const sides = {};
  for (const c of ['w', 'b']) sides[c] = { accuracy: null, moves: 0, blunders: 0, mistakes: 0, inaccuracies: 0 };
  for (let i = 0; i + 1 < positions.length; i++) {
    const mover = sideOf(positions[i]);
    const before = evals[i], after = negateScore(evals[i + 1]);
    const acc = moveAccuracy(winPercent(before), winPercent(after));
    const tag = judgement(before, after);
    const s = sides[mover];
    s.moves++;
    if (tag) s[tag === 'inaccuracy' ? 'inaccuracies' : tag + 's']++;
    per.push({ mover, acc, tag });
  }
  const ga = gameAccuracy(whiteWin, sideOf(positions[0]));
  sides.w.accuracy = ga.w;
  sides.b.accuracy = ga.b;
  const both = [ga.w, ga.b].filter((x) => x != null);
  return {
    score: both.length ? both.reduce((a, b) => a + b, 0) / both.length : null,
    white: ga.w,
    black: ga.b,
    sides,
    blunders: sides.w.blunders + sides.b.blunders,
    mistakes: sides.w.mistakes + sides.b.mistakes,
    inaccuracies: sides.w.inaccuracies + sides.b.inaccuracies,
    per,
    evals: white,
  };
}
