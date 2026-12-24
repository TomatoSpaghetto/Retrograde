// Engine-guided games: Stockfish picks the moves, the Rust solver only vetoes moves after which the
// target can no longer be reached in the plies left. This finds games that reach the target while
// playing as well as possible, which is what grades highest.
import { Engine, winPct } from './engine.js';

/** A persistent solver worker answering quick feasibility questions. */
export class Oracle {
  constructor() {
    this.worker = new Worker(new URL('./solver-worker.js', import.meta.url), { type: 'module' });
    this.seq = 0;
    this.wait = new Map();
    this.worker.onmessage = (e) => {
      if (e.data.type !== 'done') return;
      this.wait.get(e.data.id)?.(e.data.result);
      this.wait.delete(e.data.id);
    };
    this.worker.onerror = () => { for (const r of this.wait.values()) r({ ok: false, error: 'oracle crashed' }); this.wait.clear(); };
  }
  ask(type, payload) {
    const id = ++this.seq;
    return new Promise((resolve) => { this.wait.set(id, resolve); this.worker.postMessage({ id, type, ...payload }); });
  }
  children(fen, target, opts) { return this.ask('children', { fen, target, opts }); }
  feasible(fen, target, maxPlies, opts, nodeLimit) { return this.ask('feasible', { fen, target, maxPlies, opts, nodeLimit }); }
  terminate() { this.worker.terminate(); for (const r of this.wait.values()) r({ ok: false, stopped: true }); this.wait.clear(); }
}

/** Seeded random numbers so each run is repeatable. */
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
}

export class GuidedSearch {
  constructor(engines = 2) {
    this.engines = Array.from({ length: engines }, (_, i) => new Engine('guide' + i));
    this.engine = this.engines[0];
    this.oracle = null;
    this.cancelled = false;
  }

  stop() {
    this.cancelled = true;
    for (const e of this.engines) e.stop();
    this.oracle?.terminate();
    this.oracle = null;
  }

  /** Ranks candidate moves with Stockfish restricted to them (best first for the side to move). */
  async rank(fen, ucis, nodes, engine = this.engine, multipvMax = 4) {
    const multipv = Math.min(multipvMax, ucis.length);
    const r = await engine.go(fen, { nodes, multipv, searchmoves: ucis, keep: true });
    const seen = new Set();
    const out = [];
    for (const l of r.lines) {
      const u = l.pv?.[0];
      if (u && !seen.has(u)) { seen.add(u); out.push({ u, ev: { cp: l.cp, mate: l.mate } }); }
    }
    for (const u of ucis) if (!seen.has(u)) out.push({ u, ev: null });
    return out;
  }

  /**
   * Plays one game from start to target within `budget` plies.
   * `witness` is a known path from start to the target; at every ply we keep one, so when Stockfish's
   * preferred moves can't be cheaply proven to still reach the target we follow the witness instead,
   * and the game can never dead-end.
   * variety: 0 = always Stockfish's top move; higher = sometimes a near-equal alternative.
   */
  async game({ start, target, opts, budget, variety, seed, nodes, nodeLimit, witness, onStep }) {
    const rand = rng(seed);
    const whiteToMove = (f) => (f.split(' ')[1] || 'w') === 'w';
    const line = [];
    let fen = start;
    let wit = witness.slice();
    let engineMoves = 0;
    while (!this.cancelled && line.length < budget + 2) {
      const left = budget - line.length;
      const kids = await this.oracle.children(fen, target, opts);
      if (!kids.ok) return null;
      const hit = kids.children.find((c) => c.reaches_target);
      if (hit) { line.push(hit.uci); return { line, engineMoves: engineMoves + 1 }; }
      const options = kids.children.filter((c) => c.lower_bound != null && c.lower_bound <= left - 1);
      let ranked = options.length ? await this.rank(fen, options.map((c) => c.uci), nodes) : [];
      if (variety > 0 && ranked.length > 1 && ranked[1].ev && ranked[0].ev && rand() < variety) {
        const sgn = whiteToMove(fen) ? 1 : -1;
        const val = (e) => sgn * (e.cp ?? (e.mate > 0 ? 3000 : -3000));
        if (val(ranked[0].ev) - val(ranked[1].ev) <= 35) [ranked[0], ranked[1]] = [ranked[1], ranked[0]];
      }
      let chosen = null;
      for (let i = 0; i < Math.min(ranked.length, 3) && !this.cancelled; i++) {
        const u = ranked[i].u;
        if (u === wit[0]) { chosen = { u, wit: wit.slice(1) }; break; }
        const f = await this.oracle.feasible(this.after(fen, u), target, left - 1, opts, nodeLimit);
        if (f.ok && f.feasibility.verdict === 'yes') { chosen = { u, wit: f.feasibility.line }; break; }
      }
      if (chosen) engineMoves++;
      else if (wit.length) chosen = { u: wit[0], wit: wit.slice(1) };
      else return null;
      line.push(chosen.u);
      fen = this.after(fen, chosen.u);
      wit = chosen.wit;
      onStep?.(line.length, budget);
    }
    return null;
  }

  /**
   * Runs several guided games with different slack and variety.
   * onGame(ucis) for each game found; onProgress({done, total, step, budget}).
   */
  /**
   * Beam search over whole games. Each partial game is scored by its total accuracy loss as
   * Stockfish sees it (the same measure the grader uses), so move orders that walk into forced
   * concessions — e.g. attacking a piece the target says can't move — are dropped early.
   */
  async beam({ start, target, opts, budget, width, nodes, nodeLimit, witness, startEv, onStep }) {
    const mover = (f) => (f.split(' ')[1] || 'w');
    const moverPct = (ev, m) => { const w = winPct(ev); return m === 'w' ? w : 100 - w; };
    let beam = [{ fen: start, moves: [], cost: 0, ev: startEv, wit: witness.slice() }];
    const finished = [];
    for (let ply = 0; ply < budget + 2 && beam.length && !this.cancelled; ply++) {
      // 1. Score every candidate move of every line (Stockfish, restricted to moves that can still reach the target).
      const cands = [];
      let qi = 0;
      const work = async (engine) => {
        while (qi < beam.length && !this.cancelled) {
          const line = beam[qi++];
          const left = budget - line.moves.length;
          const kids = await this.oracle.children(line.fen, target, opts);
          if (!kids.ok) continue;
          const options = kids.children.filter((c) => c.reaches_target || (c.lower_bound != null && c.lower_bound <= left - 1));
          if (!options.length) continue;
          const hits = new Set(options.filter((c) => c.reaches_target).map((c) => c.uci));
          const ranked = await this.rank(line.fen, options.map((c) => c.uci), nodes, engine, 5);
          const m = mover(line.fen);
          const before = moverPct(line.ev, m);
          for (const r of ranked) {
            if (!r.ev) continue;
            cands.push({ line, u: r.u, ev: r.ev, hit: hits.has(r.u), left, cost: line.cost + Math.max(0, before - moverPct(r.ev, m)) });
          }
        }
      };
      await Promise.all(this.engines.map((e) => work(e)));
      // 2. Keep the cheapest ones, proving each still reaches the target only when it would survive.
      cands.sort((x, y) => x.cost - y.cost);
      const next = new Map();
      for (const c of cands) {
        if (next.size >= width || this.cancelled) break;
        const fen = this.after(c.line.fen, c.u);
        const key = fen.split(' ').slice(0, 4).join(' ');
        if (next.has(key)) continue;
        let wit = null;
        if (c.hit) wit = [];
        else if (c.u === c.line.wit[0]) wit = c.line.wit.slice(1);
        else {
          const f = await this.oracle.feasible(fen, target, c.left - 1, opts, nodeLimit);
          if (f.ok && f.feasibility.verdict === 'yes') wit = f.feasibility.line;
        }
        if (!wit) continue;
        const child = { fen, moves: [...c.line.moves, c.u], cost: c.cost, ev: c.ev, wit };
        if (c.hit) finished.push(child); else next.set(key, child);
      }
      // 3. Nothing could be proven: follow the known path from the best line.
      if (!next.size && !finished.length && beam[0]?.wit.length) {
        const line = beam[0];
        const u = line.wit[0];
        const ev = (await this.rank(line.fen, [u], nodes, this.engine, 1))[0]?.ev || line.ev;
        const m = mover(line.fen);
        const child = { fen: this.after(line.fen, u), moves: [...line.moves, u], cost: line.cost + Math.max(0, moverPct(line.ev, m) - moverPct(ev, m)), ev, wit: line.wit.slice(1) };
        if (!child.wit.length) finished.push(child); else next.set(child.fen, child);
      }
      beam = [...next.values()];
      onStep?.(ply + 1, budget);
    }
    finished.sort((a, b) => a.cost / a.moves.length - b.cost / b.moves.length);
    return finished;
  }

  async run({ start, target, opts, base, witness = null, count = 6, nodes = 20000, nodeLimit = 40000, width = 6, after, onGame, onProgress }) {
    this.cancelled = false;
    this.after = after;
    this.oracle = new Oracle();
    await Promise.all(this.engines.map((e) => e.start()));
    const done = () => { onProgress?.({ done: 1, total: 1, step: 0, budget: 0 }); this.oracle?.terminate(); this.oracle = null; };
    let wit = witness;
    if (!wit) {
      const f = await this.oracle.feasible(start, target, base + 6, opts, 3000000);
      if (!f.ok || f.feasibility.verdict !== 'yes') { done(); return; }
      wit = f.feasibility.line;
    }
    base = Math.max(base, wit.length);
    const startEv = (await this.engine.evaluate(start, nodes));
    const slacks = count <= 3 ? [0, 2] : count <= 6 ? [0, 2, 4] : [0, 2, 4, 6];
    const perBeam = Math.max(1, Math.ceil(count / slacks.length));
    const seen = new Set();
    for (let i = 0; i < slacks.length && !this.cancelled; i++) {
      const budget = base + slacks[i];
      onProgress?.({ done: i, total: slacks.length, step: 0, budget });
      const games = await this.beam({ start, target, opts, budget, width, nodes, nodeLimit, witness: wit, startEv,
        onStep: (step) => onProgress?.({ done: i, total: slacks.length, step, budget }) });
      let n = 0;
      for (const g of games) {
        const k = g.moves.join(' ');
        if (seen.has(k)) continue;
        seen.add(k);
        onGame?.(g.moves);
        if (++n >= perBeam) break;
      }
    }
    done();
  }
}
