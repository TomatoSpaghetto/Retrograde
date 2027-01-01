export const GRADE_NODES = 20000;

export const evalKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

export class EvalCache {
  constructor(nodes = GRADE_NODES, maxEntries = 60000) {
    this.nodes = nodes;
    this.maxEntries = maxEntries;
    this.done = new Map();
    this.pending = new Map();
    this.gen = 0;
  }

  peek(fen) { return this.done.get(evalKey(fen)); }

  get(engine, fen) {
    const k = evalKey(fen);
    const hit = this.done.get(k);
    if (hit) return Promise.resolve(hit);
    let p = this.pending.get(k);
    if (p) {
      const other = p.engine;
      return p.catch((err) => {
        if (err?.message === 'cancelled' && other !== engine) return this.get(engine, fen);
        throw err;
      });
    }
    const gen = this.gen;
    p = engine.evaluateRelative(fen, this.nodes).then((ev) => {
      if (this.pending.get(k) === p) this.pending.delete(k);
      if (ev.cp == null && ev.mate == null) throw new Error('Stockfish returned no score');
      if (gen !== this.gen) return ev;
      if (this.done.size >= this.maxEntries) this.done.delete(this.done.keys().next().value);
      this.done.set(k, ev);
      return ev;
    }, (err) => { if (this.pending.get(k) === p) this.pending.delete(k); throw err; });
    p.engine = engine;
    this.pending.set(k, p);
    return p;
  }

  clear() { this.gen++; this.done.clear(); this.pending.clear(); }
}
