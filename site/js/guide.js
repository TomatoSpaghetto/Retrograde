import { Engine } from './engine.js';
import { EvalCache } from './evals.js';
import { winPercent, moveAccuracy, moveCost, negateScore, toWhite } from './accuracy.js';
import { summarize } from './grader.js';

const TRAP = /unreachable|RuntimeError|out of bounds|recursive use|already borrowed|memory|wasm/i;

export class Oracle {
  constructor() {
    this.worker = null;
    this.seq = 0;
    this.wait = new Map();
    this.closed = false;
  }
  spawn() {
    const w = new Worker(new URL('./solver-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      if (e.data.type !== 'done') return;
      const r = e.data.result;
      this.wait.get(e.data.id)?.(r);
      this.wait.delete(e.data.id);
      if (r && r.ok === false && TRAP.test(String(r.error || ''))) this.reset(w, 'The solver stopped and was restarted.');
    };
    w.onerror = (e) => { e.preventDefault?.(); this.reset(w, 'The solver crashed.'); };
    w.onmessageerror = () => this.reset(w, 'The solver sent an unreadable answer.');
    return w;
  }
  reset(w, error) {
    if (this.worker !== w) return;
    w.terminate();
    this.worker = null;
    for (const r of this.wait.values()) r({ ok: false, error });
    this.wait.clear();
  }
  ask(type, payload) {
    if (this.closed) return Promise.resolve({ ok: false, stopped: true });
    if (!this.worker) this.worker = this.spawn();
    const id = ++this.seq;
    return new Promise((resolve) => { this.wait.set(id, resolve); this.worker.postMessage({ id, type, ...payload }); });
  }
  children(fen, target, opts) { return this.ask('children', { fen, target, opts }); }
  bounds(fen, target, opts) { return this.ask('bounds', { fen, target, opts }); }
  feasible(fen, target, maxPlies, opts, nodeLimit) { return this.ask('feasible', { fen, target, maxPlies, opts, nodeLimit }); }
  complete(fen, target, maxPlies, opts, width, maxWidth, ms) { return this.ask('complete', { fen, target, maxPlies, opts, width, maxWidth, ms }); }
  graph(fen, target, minPlies, maxPlies, opts, maxPositions, nodeLimit, ms) { return this.ask('graph', { fen, target, minPlies, maxPlies, opts, maxPositions, nodeLimit, ms }); }
  unmoves(fen) { return this.ask('unmoves', { fen }); }
  check(start, target, opts) { return this.ask('check', { start, target, opts }); }
  terminate() {
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    for (const r of this.wait.values()) r({ ok: false, stopped: true });
    this.wait.clear();
  }
}

const now = () => performance.now();
const key4 = (fen) => fen.split(' ').slice(0, 4).join(' ');
const sideOf = (fen) => (fen.split(' ')[1] === 'b' ? 'b' : 'w');

const whiteWin = (ev, fen) => winPercent(toWhite(ev, sideOf(fen)));

const edgeCost = (before, after) => moveCost(moveAccuracy(winPercent(before), winPercent(negateScore(after))));

class Stopped extends Error {}

function indexGraph(g) {
  const n = g.fens.length;
  const kids = Array.from({ length: n }, () => []);
  const parents = Array.from({ length: n }, () => []);
  for (const [a, b, u] of g.edges) { kids[a].push({ u, to: b }); parents[b].push(a); }
  const dist = new Array(n).fill(Infinity);
  const queue = [];
  for (const i of g.goals) { dist[i] = 0; queue.push(i); }
  for (let h = 0; h < queue.length; h++) {
    const b = queue[h];
    for (const a of parents[b]) if (dist[a] === Infinity) { dist[a] = dist[b] + 1; queue.push(a); }
  }
  return { fens: g.fens, kids, dist, goal: new Set(g.goals), index: new Map(g.fens.map((f, i) => [key4(f), i])) };
}

function plainMaterial(fen) {
  const n = {};
  for (const ch of fen.split(' ')[0]) if (/[a-z]/i.test(ch)) n[ch] = (n[ch] || 0) + 1;
  const max = { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 };
  return Object.entries(n).every(([ch, k]) => k <= max[ch.toLowerCase()]);
}

function graphFinish(d, at) {
  const out = [];
  while (d.dist[at] > 0) {
    const k = d.kids[at].find((x) => d.dist[x.to] === d.dist[at] - 1);
    if (!k) break;
    out.push(k.u);
    at = k.to;
  }
  return out;
}

export const DEFAULTS = {
  rankNodes: 16000,
  rankLines: 6,
  progressLines: 2,
  progressNodes: 8000,
  progressAlways: false,
  width: 6,
  verify: 2,
  proveBelow: 12,
  proveNodes: 60000,
  checks: 3,
  completeWidth: 300,
  completeMaxWidth: 600,
  completeMs: 300,
  mu: 1,
  slack: 2.5,
  shrink: true,
  rho: 0.07,
  unknownCost: 1,
  muW: 0.5,
  recheck: 2,
  paces: [1.04, 1.12, 1.0, 1.2],
  overrun: 6,
  maxStretch: 1.3,
  maxExtra: 6,
  bookBonus: 0.25,
  bookPrefixes: true,
  bookWidth: 200,
  bookLag: 2,
  bookLines: 4,
  guideBonus: 0.15,
  bookEvery: 2,
  taboo: 0.12,
  tabooPlies: 16,
  dagBelow: 8,
  dagPositions: 20000,
  dagNodes: 400000,
  dagMs: 1500,
  dagWidth: 2,
  dagSlack: 4,
  tails: false,
  tailDepth: 4,
  tailWidth: 4,
  tailCands: 12,
  tailEvery: 3,
  tailShare: 0.08,
  repairShare: 0.2,
  exhaustMax: 160,
  beam: true,
  maxPasses: Infinity,
  repair: true,
  merge: true,
};

export class GuidedSearch {
  constructor({ engines = 2, cache = new EvalCache(), oracle = null, book = null, settings = {}, profile = undefined } = {}) {
    this.engines = Array.from({ length: engines }, (_, i) => new Engine('guide' + i, profile));
    this.cache = cache;
    this.book = book;
    this.oracleGiven = oracle;
    this.oracle = null;
    this.cfg = { ...DEFAULTS, ...settings };
    this.cancelled = false;
    this.stats = { evals: 0, ranks: 0, proofs: 0, completions: 0, graphs: 0, plies: 0, passes: 0, merged: 0, repaired: 0, book: 0, ms: { expand: 0, verify: 0, select: 0 } };
  }

  stop() {
    this.cancelled = true;
    for (const e of this.engines) e.stop();
    if (!this.oracleGiven) this.oracle?.terminate();
  }

  check() { if (this.cancelled) throw new Stopped(); }

  async evalFen(fen, engine) {
    this.check();
    const fresh = !this.cache.peek(fen);
    const t = fresh ? now() : 0;
    if (fresh) this.stats.evals++;
    const ev = await this.cache.get(engine, fen);
    if (fresh) this.stats.evalMs = (this.stats.evalMs || 0) + (now() - t);
    this.check();
    return ev;
  }

  evalTime() { return this.stats.evals ? this.stats.evalMs / this.stats.evals : 60; }

  async rank(fen, ucis, nodes, lines, engine) {
    this.check();
    this.stats.ranks++;
    const multipv = Math.min(lines, ucis.length);
    const r = await engine.go(fen, { nodes, multipv, searchmoves: ucis, keep: true, relative: true });
    this.check();
    const out = [];
    const seen = new Set();
    for (const l of r.lines) {
      const u = l.pv?.[0];
      if (!u || seen.has(u) || (l.cp == null && l.mate == null)) continue;
      seen.add(u);
      out.push({ u, ev: { cp: l.cp, mate: l.mate } });
    }
    return out;
  }

  async run({ start, target, opts = {}, deadline, minPlies = 0, knownPlies = null, lengthHint = null, seeds = [], guides = [], after, onGame, onProgress }) {
    this.cancelled = false;
    this.deadline = deadline;
    this.after = after;
    this.start = start;
    this.target = target;
    this.opts = opts;
    this.onGame = onGame;
    this.onProgress = onProgress;
    this.oracle = this.oracleGiven || new Oracle();
    this.games = [];
    this.reported = new Set();
    this.graph = new Map();
    this.fenOf = new Map();
    this.goals = new Set();
    this.taboo = new Map();
    this.completions = new Map();
    this.graphs = new Map();
    this.rootWit = null;
    try {
      await Promise.all(this.engines.map((e) => e.start()));
      this.check();
      const total = Math.max(1, deadline - now());
      const rb = await this.oracle.bounds(start, target, opts);
      const b = rb.ok ? rb.bounds : {};
      this.root = { work: b.work ?? 0, w: b.white_work ?? 0, b: b.black_work ?? 0 };
      this.minPlies = Math.max(minPlies, b.lower_bound ?? 0);
      this.lengthHint = lengthHint && lengthHint >= this.minPlies ? lengthHint : null;
      const repairFrom = deadline - total * this.cfg.repairShare;
      const startEv = await this.evalFen(start, this.engines[0]);
      this.targetWin = await this.targetWinFor(target, opts);
      const known = () => (typeof knownPlies === 'function' ? knownPlies() : knownPlies);
      const takeSeeds = async () => {
        const real = typeof guides === 'function' ? guides() : guides;
        const realIds = new Set(real.map((m) => m.join(' ')));
        for (const sd of [...real, ...(typeof seeds === 'function' ? seeds() : seeds)].slice(0, 8)) {
          if (now() > deadline) break;
          await this.adopt(sd, null, { seed: true });
        }
        for (const g of this.games) if (g.seed && realIds.has(g.moves.join(' '))) g.real = true;
        this.guide = new Map();
        for (const moves of real) {
          let f = this.start;
          for (const u of moves) {
            const k = key4(f);
            if (!this.guide.has(k)) this.guide.set(k, new Set());
            this.guide.get(k).add(u);
            f = this.after(f, u);
          }
        }
      };
      await takeSeeds();
      this.shortest = await this.shortestKnown(known());
      this.prefixes = this.cfg.bookPrefixes && this.book ? await this.bookLines(startEv) : [];
      this.tailList = this.cfg.tails ? await this.findTails(now() + total * this.cfg.tailShare) : [];
      let pass = 0;
      const own = () => this.games.some((g) => !g.seed || g.real);
      let lastPass = 0;
      while (this.cfg.beam && pass < this.cfg.maxPasses && !this.cancelled && now() < deadline && (pass === 0 || now() < repairFrom || !own())) {
        if (pass > 0 && own() && now() + 0.8 * lastPass > repairFrom) break;
        const passStart = now();
        if (pass > 0) {
          await takeSeeds();
          const k = known();
          for (const g of this.games) if (this.shortest == null || g.moves.length < this.shortest) this.shortest = g.moves.length;
          if (k != null && (this.shortest == null || k < this.shortest)) this.shortest = k;
        }
        const pace = this.cfg.paces[pass % this.cfg.paces.length];
        const width = Math.min(16, this.cfg.width + 2 * Math.floor(pass / this.cfg.paces.length));
        const tail = this.tailList?.length && pass % this.cfg.tailEvery === 1
          ? this.tailList[Math.floor(pass / this.cfg.tailEvery) % this.tailList.length] : null;
        if (tail) await this.tailPass({ pace, width, startEv, deadline: own() ? repairFrom : deadline, pass, tail });
        else await this.beam({ pace, width, startEv, deadline: own() ? repairFrom : deadline, pass });
        if (this.cfg.merge) await this.merge();
        lastPass = now() - passStart;
        pass++;
      }
      await takeSeeds();
      if (this.cfg.repair) await this.repairAll(deadline);
      if (this.cfg.merge) await this.merge();
    } catch (err) {
      if (!(err instanceof Stopped) && err?.message !== 'cancelled') throw err;
    } finally {
      if (!this.oracleGiven) this.oracle?.terminate();
      this.oracle = null;
    }
    return this.games.slice().sort((a, b) => b.score - a.score);
  }

  async targetWinFor(target, opts) {
    if (opts.pieces_anywhere || opts.any_squares?.length || opts.ignore_side_to_move) return null;
    return whiteWin(await this.evalFen(target, this.engines[0]), target);
  }

  maxLen() {
    const base = this.lengthHint ?? this.shortest ?? this.minPlies + 20;
    return Math.ceil(base * this.cfg.maxStretch) + this.cfg.maxExtra;
  }

  naturalPlies(pace) {
    if (this.lengthHint) return Math.max(this.minPlies, Math.round(this.lengthHint * (0.96 + (pace - 1) / 2)));
    const base = this.shortest ?? Math.round(this.root.work * 1.25);
    return Math.max(this.minPlies, Math.round(base * pace));
  }

  async shortestKnown(knownPlies) {
    let best = null;
    for (const g of this.games) if (!best || g.moves.length < best.length) best = g.moves;
    const cap = Math.min(200, Math.max(this.minPlies + 40, this.minPlies * 2));
    const left = () => this.deadline - now();
    if (!best) {
      for (const [w, mw, ms] of [[300, 1200, 1500], [2000, 8000, 5000]]) {
        if (left() < 400) break;
        const r = await this.oracle.complete(this.start, this.target, cap, this.opts, w, mw, Math.min(ms, Math.round(left() * 0.3)));
        this.check();
        if (r.ok && r.feasibility.verdict === 'yes') { best = r.feasibility.line; break; }
        if (r.ok && r.feasibility.verdict === 'no') break;
      }
    }
    if (best && !(knownPlies != null && knownPlies < best.length - 2)) {
      for (let t = 0; t < 2 && best.length > this.minPlies && left() > 400; t++) {
        const r = await this.oracle.complete(this.start, this.target, best.length - 1, this.opts, 1000, 4000, Math.min(1500, Math.round(left() * 0.2)));
        this.check();
        if (r.ok && r.feasibility.verdict === 'yes' && r.feasibility.line.length < best.length) best = r.feasibility.line;
        else break;
      }
    }
    this.rootWit = best;
    const lens = [best?.length, knownPlies].filter((x) => x != null);
    return lens.length ? Math.min(...lens) : null;
  }

  async scoreGame(fens) {
    const evals = [];
    for (const f of fens) evals.push(this.cache.peek(f) || await this.evalFen(f, this.engines[0]));
    return summarize(fens, evals);
  }

  addEdge(fromFen, u, toFen) {
    const a = key4(fromFen);
    let m = this.graph.get(a);
    if (!m) {
      if (this.graph.size >= 200000) return;
      this.graph.set(a, (m = new Map()));
    }
    m.set(u, toFen);
    if (!this.fenOf.has(a)) this.fenOf.set(a, fromFen);
    const b = key4(toFen);
    if (!this.fenOf.has(b)) this.fenOf.set(b, toFen);
  }

  async adopt(moves, replaces, { seed = false, origin = seed ? 'seed' : 'pass' } = {}) {
    const id = moves.join(' ');
    if (this.reported.has(id)) return null;
    if (!seed && moves.length > this.maxLen()) return null;
    const fens = [this.start];
    for (const u of moves) fens.push(this.after(fens[fens.length - 1], u));
    const end = await this.oracle.bounds(fens[fens.length - 1], this.target, this.opts);
    this.check();
    if (!end.ok || !end.bounds.reaches_target) return null;
    const grade = await this.scoreGame(fens);
    if (grade.score == null) return null;
    const game = { moves, fens, grade, score: grade.score, seed, origin };
    this.reported.add(id);
    for (let i = 0; i < moves.length; i++) this.addEdge(fens[i], moves[i], fens[i + 1]);
    this.goals.add(key4(fens[fens.length - 1]));
    const swap = replaces && !replaces.seed;
    if (swap) this.games = this.games.filter((g) => g !== replaces);
    this.games.push(game);
    if (!seed) this.onGame?.(moves, swap ? replaces.moves : null, grade);
    return game;
  }

  progress(p) {
    const own = this.games.filter((g) => !g.seed);
    const best = own.reduce((m, g) => Math.max(m, g.score), 0);
    this.onProgress?.({ games: own.length, best: best || null, ...p });
  }

  lag(cfg, plies, ww, bw) {
    if (!cfg.schedule) return 0;
    const f = Math.max(0, 1 - plies / cfg.natural);
    const slack = this.cfg.slack * (this.cfg.shrink ? f : 1);
    return Math.max(0, ww - cfg.root.w * f - slack) + Math.max(0, bw - cfg.root.b * f - slack);
  }

  gapAt(cfg, plies, w) {
    return cfg.targetWin == null || w == null ? 0 : Math.abs(w - cfg.targetWin);
  }

  tabooCost(cfg, ply, u) {
    if (!cfg.taboo || ply >= this.cfg.tabooPlies) return 0;
    return this.cfg.taboo * (this.taboo.get(`${ply % 2}:${u}`) || 0);
  }

  completion(fen, cfg, left) {
    const k = `${key4(fen)}|${left}|${cfg.target}`;
    let p = this.completions.get(k);
    if (!p) {
      this.stats.completions++;
      if (this.completions.size >= 20000) this.completions.delete(this.completions.keys().next().value);
      p = this.oracle.complete(fen, cfg.target, left, cfg.opts, this.cfg.completeWidth, this.cfg.completeMaxWidth, this.cfg.completeMs)
        .then((r) => (r.ok ? r.feasibility : null));
      this.completions.set(k, p);
    }
    return p.then((f) => { this.check(); return f; });
  }

  graphFor(fen, cfg, left) {
    const k = `${key4(fen)}|${left}|${cfg.target}|${JSON.stringify(cfg.opts || {})}`;
    let p = this.graphs.get(k);
    if (!p) {
      this.stats.graphs++;
      if (this.graphs.size >= 64) this.graphs.delete(this.graphs.keys().next().value);
      p = this.oracle.graph(fen, cfg.target, 1, left, cfg.opts, this.cfg.dagPositions, this.cfg.dagNodes, this.cfg.dagMs)
        .then((r) => {
          if (!r.ok) return null;
          if (!r.graph.goals.length) return r.graph.complete ? 'dead' : null;
          return indexGraph(r.graph);
        });
      this.graphs.set(k, p);
    }
    return p.then((d) => { this.check(); return d; });
  }

  async rootWitness(lmax) {
    let best = null;
    for (const g of this.games) if (g.moves.length <= lmax && (!best || g.moves.length < best.length)) best = g.moves;
    if (best) return best;
    if (this.rootWit && this.rootWit.length <= lmax) return this.rootWit;
    for (const [w, mw, ms] of [[300, 1200, 1500], [2000, 8000, 5000]]) {
      const r = await this.oracle.complete(this.start, this.target, lmax, this.opts, w, mw, ms);
      this.check();
      if (r.ok && r.feasibility.verdict === 'yes') return (this.rootWit = r.feasibility.line);
      if (r.ok && r.feasibility.verdict === 'no') return null;
    }
    return null;
  }

  async expand(line, engine, cfg) {
    const left = cfg.lmax - line.moves.length;
    if (line.gpre) {
      const d = await line.gpre;
      line.gpre = null;
      if (d === 'dead') return [];
      if (d) { line.dag = d; line.at = d.index.get(key4(line.fen)) ?? 0; line.wit = null; }
    }
    if (line.dag) return this.expandGraph(line, engine, cfg, left);
    const kids = await this.oracle.children(line.fen, cfg.target, cfg.opts);
    this.check();
    if (!kids.ok) return [];
    const ok = kids.children.filter((c) => c.reaches_target || (c.lower_bound != null && c.lower_bound <= left - 1));
    if (!ok.length) return [];
    const byUci = new Map(ok.map((c) => [c.uci, c]));
    const list = await this.rank(line.fen, ok.map((c) => c.uci), this.cfg.rankNodes, cfg.rankLines ?? this.cfg.rankLines, engine);
    const white = sideOf(line.fen) === 'w';
    if (cfg.schedule && this.cfg.progressLines > 0 && (line.lag > 0 || this.cfg.progressAlways)) {
      const own = (c) => (white ? c.white_work : c.black_work);
      const mine = white ? line.ww : line.bw;
      const listed = new Set(list.map((r) => r.u));
      const prog = ok.filter((c) => !listed.has(c.uci) && own(c) != null && own(c) < mine)
        .sort((a, b) => own(a) - own(b)).slice(0, this.cfg.progressLines);
      if (prog.length) list.push(...await this.rank(line.fen, prog.map((c) => c.uci), this.cfg.progressNodes, prog.length, engine));
    }
    const book = cfg.book && this.book && this.cfg.bookBonus > 0 ? this.book.moves(line.fen).filter((m) => byUci.has(m.u)).slice(0, this.cfg.bookLines) : [];
    if (book.length) {
      this.stats.book++;
      const missing = book.filter((m) => !list.some((r) => r.u === m.u)).map((m) => m.u);
      if (missing.length) list.push(...await this.rank(line.fen, missing, this.cfg.progressNodes, missing.length, engine));
    }
    const bookN = new Map(book.map((m) => [m.u, m.n]));
    const guided = [...(this.guide?.get(key4(line.fen)) || [])].filter((u) => byUci.has(u));
    const unlisted = guided.filter((u) => !list.some((r) => r.u === u));
    if (unlisted.length) list.push(...await this.rank(line.fen, unlisted, this.cfg.progressNodes, unlisted.length, engine));
    const guideSet = new Set(guided);
    const wm = line.wit?.length ? line.wit[0] : null;
    if (wm && byUci.has(wm) && !list.some((r) => r.u === wm)) list.push({ u: wm, ev: null });
    const bestWin = list[0]?.ev ? winPercent(list[0].ev) : null;
    const plies = line.moves.length + 1;
    return list.map((r) => {
      const kid = byUci.get(r.u);
      const win = r.ev ? winPercent(r.ev) : null;
      const est = win != null && bestWin != null ? moveAccuracy(bestWin, win) : 50;
      const ww = kid?.white_work ?? 0, bw = kid?.black_work ?? 0;
      const gap = win == null ? 0 : this.gapAt(cfg, plies, white ? win : 100 - win);
      return {
        line, u: r.u, fen: this.after(line.fen, r.u), hit: !!kid?.reaches_target, ww, bw, left, gap, lb: kid?.lower_bound ?? null,
        lag: this.lag(cfg, plies, ww, bw),
        pen: this.tabooCost(cfg, line.moves.length, r.u) - this.cfg.bookBonus * Math.min(1, Math.log10(1 + (bookN.get(r.u) || 0)) / 2.5)
          - (guideSet.has(r.u) ? this.cfg.guideBonus : 0),
        wit: wm && r.u === wm ? line.wit.slice(1) : null, estCost: line.cost + moveCost(est),
      };
    });
  }

  async bookLines(startEv) {
    const lmax = this.maxLen();
    const natural = this.naturalPlies(1.04);
    const cfg = { schedule: true, natural, root: this.root };
    let level = [{ fen: this.start, moves: [], fens: [this.start], ww: this.root.w, bw: this.root.b, work: this.root.work }];
    const ends = [];
    const hits = [];
    const seen = new Set();
    const late = () => now() > this.deadline;
    for (let ply = 0; ply < lmax && level.length && !late(); ply++) {
      this.check();
      const next = [];
      for (const line of level) {
        if (late()) break;
        const book = this.book.moves(line.fen);
        let grew = false;
        if (book.length) {
          const kids = await this.oracle.children(line.fen, this.target, this.opts);
          this.check();
          const by = kids.ok ? new Map(kids.children.map((c) => [c.uci, c])) : new Map();
          for (const m of book) {
            const c = by.get(m.u);
            if (!c) continue;
            const moves = [...line.moves, m.u];
            if (c.reaches_target) { hits.push(moves); grew = true; continue; }
            if (c.lower_bound == null || c.lower_bound > lmax - ply - 1) continue;
            if (this.lag(cfg, ply + 1, c.white_work ?? 0, c.black_work ?? 0) > this.cfg.bookLag) continue;
            const fen = this.after(line.fen, m.u);
            const k = key4(fen);
            if (seen.has(k)) continue;
            seen.add(k);
            grew = true;
            next.push({ fen, moves, fens: [...line.fens, fen], ww: c.white_work ?? 0, bw: c.black_work ?? 0, work: c.work ?? 0, lb: c.lower_bound, n: m.n });
          }
        }
        if (!grew && line.moves.length) ends.push(line);
      }
      next.sort((a, b) => a.work - b.work || b.n - a.n);
      for (const l of next.slice(this.cfg.bookWidth)) ends.push(l);
      level = next.slice(0, this.cfg.bookWidth);
    }
    ends.push(...level);
    for (const moves of hits.slice(0, 3)) await this.adopt(moves, null, { origin: 'book' });
    ends.sort((a, b) => b.moves.length - a.moves.length || a.work - b.work);
    const picked = [];
    const used = new Set();
    for (const l of ends) {
      if (picked.length >= 4) break;
      const head = l.moves.slice(0, Math.max(2, l.moves.length - 6)).join(' ');
      if (used.has(head)) continue;
      used.add(head);
      picked.push(l);
    }
    const todo = [...new Set(picked.flatMap((l) => l.fens.slice(1)))];
    let qi = 0;
    await Promise.all(this.engines.map(async (engine) => { while (qi < todo.length && !late()) await this.evalFen(todo[qi++], engine); }));
    const out = [];
    for (const l of picked) {
      let cost = 0;
      let ev = startEv;
      let whole = true;
      for (let i = 1; i < l.fens.length; i++) {
        const e = this.cache.peek(l.fens[i]) || (late() ? null : await this.evalFen(l.fens[i], this.engines[0]));
        if (!e) { whole = false; break; }
        this.addEdge(l.fens[i - 1], l.moves[i - 1], l.fens[i]);
        cost += edgeCost(ev, e);
        ev = e;
      }
      if (whole) out.push({ moves: l.moves, fens: l.fens, cost, ev, ww: l.ww, bw: l.bw, lb: l.lb ?? 0 });
    }
    this.stats.bookLines = out.map((l) => l.moves.length);
    return out;
  }

  async findTails(until) {
    const o = this.opts;
    if (o.pieces_anywhere || o.any_squares?.length || o.ignore_side_to_move) return [];
    const budget = this.maxLen();
    const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
    const targetEv = await this.evalFen(this.target, this.engines[0]);
    const reach = async (fen, d) => {
      const c = await this.oracle.check(this.start, fen, {});
      this.check();
      const lb = c.ok && c.reachability?.possible ? c.reachability.lower_bound_plies : null;
      return lb != null && lb <= budget - d ? lb : null;
    };
    const found = [];
    let level = [{ fen: this.target, ev: targetEv, moves: [], fens: [this.target], cost: 0, caps: 0 }];
    for (let trade = 1; trade <= Math.floor(this.cfg.tailDepth / 2) && level.length && now() < until; trade++) {
      const d = 2 * trade;
      const cands = [];
      for (const node of level) {
        if (now() > until) break;
        const r1 = await this.oracle.unmoves(node.fen);
        this.check();
        if (!r1.ok) continue;
        for (const p1 of r1.preds.filter((p) => p.uncaptured)) {
          if (now() > until) break;
          const s = p1.uci.slice(2, 4);
          const r2 = await this.oracle.unmoves(p1.fen);
          this.check();
          if (!r2.ok) continue;
          for (const p2 of r2.preds) {
            if (!p2.uncaptured || p2.uci.slice(2, 4) !== s) continue;
            if (Math.abs(VALUE[p1.uncaptured] - VALUE[p2.uncaptured]) > 1) continue;
            if (p1.uci.length > 4 || p2.uci.length > 4 || !plainMaterial(p2.fen)) continue;
            cands.push({ node, p1, p2 });
          }
        }
      }
      cands.sort((a, b) => Math.abs(VALUE[a.p1.uncaptured] - VALUE[a.p2.uncaptured]) - Math.abs(VALUE[b.p1.uncaptured] - VALUE[b.p2.uncaptured]));
      const ok = [];
      const seen = new Set();
      const groups = new Map();
      const cap = this.cfg.tailCands * Math.max(1, level.length);
      for (const c of cands) {
        if (now() > until || ok.length >= 3 * cap) break;
        const k = key4(c.p2.fen);
        if (seen.has(k)) continue;
        seen.add(k);
        const sig = `${key4(c.node.fen)}|${c.p1.uci.slice(2, 4)}|${c.p1.uncaptured}|${c.p2.uncaptured}|${c.p1.san[0]}`;
        if ((groups.get(sig) || 0) >= 2) continue;
        c.lb = await reach(c.p2.fen, d);
        if (c.lb == null) continue;
        groups.set(sig, (groups.get(sig) || 0) + 1);
        ok.push(c);
      }
      ok.sort((a, b) => Math.abs(VALUE[a.p1.uncaptured] - VALUE[a.p2.uncaptured]) - Math.abs(VALUE[b.p1.uncaptured] - VALUE[b.p2.uncaptured]) || a.lb - b.lb);
      const todo = ok.slice(0, cap);
      const fens = [...new Set(todo.flatMap((c) => [c.p1.fen, c.p2.fen]))];
      let qi = 0;
      await Promise.all(this.engines.map(async (engine) => {
        while (qi < fens.length && now() < until) await this.evalFen(fens[qi++], engine);
      }));
      const next = [];
      for (const c of todo) {
        const e1 = this.cache.peek(c.p1.fen), e2 = this.cache.peek(c.p2.fen);
        if (!e1 || !e2) continue;
        const a1 = moveAccuracy(winPercent(e1), winPercent(negateScore(c.node.ev)));
        const a2 = moveAccuracy(winPercent(e2), winPercent(negateScore(e1)));
        if (a1 < 80 || a2 < 80) continue;
        const t = {
          fen: c.p2.fen, ev: e2, moves: [c.p2.uci, c.p1.uci, ...c.node.moves], fens: [c.p2.fen, c.p1.fen, ...c.node.fens],
          cost: c.node.cost + edgeCost(e2, e1) + edgeCost(e1, c.node.ev), caps: c.node.caps + 2, lb: c.lb,
        };
        next.push(t);
        found.push(t);
      }
      next.sort((a, b) => a.cost / a.moves.length - b.cost / b.moves.length);
      level = next.slice(0, this.cfg.tailWidth);
    }
    for (const t of found) for (let i = 0; i < t.moves.length; i++) this.addEdge(t.fens[i], t.moves[i], t.fens[i + 1]);
    found.sort((a, b) => b.caps - a.caps || a.cost / a.moves.length - b.cost / b.moves.length);
    const out = [];
    for (const t of found) {
      if (out.length >= 4) break;
      if (out.some((x) => x.fen === t.fen)) continue;
      out.push(t);
    }
    this.stats.tails = out.map((t) => t.moves.length);
    return out;
  }

  async tailPass({ pace, width, startEv, deadline, pass, tail }) {
    const k = tail.moves.length;
    const natural = Math.max(1, this.naturalPlies(pace) - k);
    const lmax = Math.min(200, this.maxLen() - k, Math.max(this.minPlies - k + 4, natural + this.cfg.overrun));
    this.stats.passes++;
    this.stats.tailPasses = (this.stats.tailPasses || 0) + 1;
    const rb = await this.oracle.bounds(this.start, tail.fen, {});
    if (!rb.ok || rb.bounds.lower_bound == null) return;
    const b = rb.bounds;
    const wit = await this.oracle.complete(this.start, tail.fen, lmax, {}, 300, 1200, 1500);
    this.check();
    const res = await this.beamSearch({
      mu: this.cfg.mu, width, deadline, start: this.start, startEv, target: tail.fen, opts: {},
      lmax, natural, root: { work: b.work ?? 0, w: b.white_work ?? 0, b: b.black_work ?? 0 }, schedule: true, prove: true,
      targetWin: whiteWin(tail.ev, tail.fen), rootWit: wit.ok && wit.feasibility.verdict === 'yes' ? wit.feasibility.line : null,
      taboo: false, main: false, book: true,
      onPly: (ply) => this.progress({ phase: 'beam', pass: pass + 1, ply, maxPly: lmax + k }),
    });
    let n = 0;
    for (const g of res) {
      if (n >= 3) break;
      if (await this.adopt([...g.moves, ...tail.moves], null, { origin: 'tail-pass' })) n++;
    }
  }

  async expandGraph(line, engine, cfg, left) {
    const d = line.dag;
    const kids = d.kids[line.at].filter((k) => d.dist[k.to] <= left - 1);
    if (!kids.length) return [];
    const byUci = new Map(kids.map((k) => [k.u, k]));
    const lines = Math.min(kids.length, (cfg.rankLines ?? this.cfg.rankLines) + 2);
    const list = await this.rank(line.fen, kids.map((k) => k.u), this.cfg.rankNodes, lines, engine);
    const book = cfg.book && this.book && this.cfg.bookBonus > 0 ? this.book.moves(line.fen).filter((m) => byUci.has(m.u)).slice(0, this.cfg.bookLines) : [];
    const guided = [...(this.guide?.get(key4(line.fen)) || [])].filter((u) => byUci.has(u));
    const missing = [...new Set([...book.map((m) => m.u), ...guided])].filter((u) => !list.some((r) => r.u === u));
    if (missing.length) list.push(...await this.rank(line.fen, missing, this.cfg.progressNodes, missing.length, engine));
    const guideSet = new Set(guided);
    const quick = kids.filter((k) => d.dist[k.to] === Math.min(...kids.map((x) => d.dist[x.to])))[0];
    if (quick && !list.some((r) => r.u === quick.u)) list.push({ u: quick.u, ev: null });
    const bookN = new Map(book.map((m) => [m.u, m.n]));
    const white = sideOf(line.fen) === 'w';
    const bestWin = list[0]?.ev ? winPercent(list[0].ev) : null;
    return list.map((r) => {
      const k = byUci.get(r.u);
      const win = r.ev ? winPercent(r.ev) : null;
      const est = win != null && bestWin != null ? moveAccuracy(bestWin, win) : 50;
      const gap = win == null ? 0 : this.gapAt(cfg, line.moves.length + 1, white ? win : 100 - win);
      return {
        line, u: r.u, fen: this.after(line.fen, r.u), hit: d.goal.has(k.to), ww: 0, bw: 0, left, gap, lag: 0,
        pen: this.tabooCost(cfg, line.moves.length, r.u) - this.cfg.bookBonus * Math.min(1, Math.log10(1 + (bookN.get(r.u) || 0)) / 2.5)
          - (guideSet.has(r.u) ? this.cfg.guideBonus : 0),
        wit: null, dag: d, at: k.to, dist: d.dist[k.to], estCost: line.cost + moveCost(est),
      };
    });
  }

  async beamSearch(cfg) {
    const rho = cfg.rho ?? this.cfg.rho;
    const E = cfg.dagBelow ?? this.cfg.dagBelow;
    const make = (v, wit, fails) => {
      const l = {
        fen: v.fen, moves: [...v.line.moves, v.u], fens: [...v.line.fens, v.fen], cost: v.cost, ev: v.ev,
        ww: v.ww, bw: v.bw, lag: v.lag, gap: v.gapExact, wit: v.dag ? null : wit, fails, dag: v.dag || null, at: v.at ?? 0,
      };
      return l;
    };
    const pre = cfg.prefix;
    const root = pre
      ? { fen: pre.fens[pre.fens.length - 1], moves: pre.moves.slice(), fens: pre.fens.slice(), cost: pre.cost, ev: pre.ev, ww: pre.ww, bw: pre.bw, lag: 0, gap: 0, wit: null, fails: 0, dag: null, at: 0 }
      : { fen: cfg.start, moves: [], fens: [cfg.start], cost: 0, ev: cfg.startEv, ww: cfg.root?.w ?? 0, bw: cfg.root?.b ?? 0, lag: 0, gap: 0, wit: cfg.rootWit || null, fails: 0, dag: null, at: 0 };
    if (pre && cfg.prove) {
      const left = cfg.lmax - root.moves.length;
      const f = left <= E ? null : await this.completion(root.fen, cfg, left);
      if (f?.verdict === 'no') return [];
      if (f?.verdict === 'yes') root.wit = f.line;
    }
    if (E > 0 && cfg.lmax - root.moves.length <= E) root.gpre = this.graphFor(root.fen, cfg, cfg.lmax - root.moves.length);
    let beam = [root];
    const finished = [];
    const finish = (moves, cost) => finished.push({ moves, cost, plies: moves.length });
    const ends = (l) => l.wit || l.dag;
    for (let ply = root.moves.length; ply < cfg.lmax && beam.length; ply++) {
      this.check();
      if (now() > cfg.deadline) {
        for (const l of beam) {
          if (!l.gpre) continue;
          const d = await l.gpre;
          l.gpre = null;
          if (d && d !== 'dead') { l.dag = d; l.at = d.index.get(key4(l.fen)) ?? 0; }
        }
        const a = beam.filter((l) => l.wit || l.dag).sort((x, y) => x.cost - y.cost)[0];
        const rest = a ? (a.dag ? graphFinish(a.dag, a.at) : a.wit) : null;
        if (a && rest) finish([...a.moves, ...rest], a.cost + 0.5 * rest.length);
        break;
      }
      const cands = [];
      let qi = 0;
      let t = now();
      await Promise.all(this.engines.map(async (engine) => {
        while (qi < beam.length) cands.push(...await this.expand(beam[qi++], engine, cfg));
      }));
      this.stats.ms.expand += now() - t;
      t = now();
      for (const c of cands) c.est = c.estCost + cfg.mu * c.lag + rho * c.gap + c.pen + this.cfg.unknownCost * (c.wit ? 0 : c.line.fails);
      cands.sort((a, b) => a.est - b.est);
      const want = cfg.width + this.cfg.verify;
      const queue = [];
      const seen = new Set();
      const add = (c) => {
        const k = key4(c.fen);
        if (seen.has(k)) return false;
        seen.add(k);
        queue.push(c);
        return true;
      };
      for (const c of cands) if (c.hit) add(c);
      const witLines = beam.filter((l) => !l.dag && l.wit?.length).sort((x, y) => x.cost - y.cost).slice(0, 2);
      for (const l of witLines) {
        const c = cands.find((x) => x.line === l && x.u === l.wit[0]);
        if (c) add(c);
      }
      let n = 0;
      for (const c of cands) {
        if (n >= want) break;
        if (!c.hit && add(c)) n++;
      }
      let checks = 0;
      if (E > 0) {
        let g = 0;
        const slack = this.cfg.dagSlack;
        for (const c of queue) {
          if (g >= cfg.width + 2) break;
          if (c.hit || c.dag) continue;
          const left = c.left - 1;
          const near = c.lb != null && slack > 0 && c.lb + slack <= E && c.lb + slack < left ? c.lb + slack : null;
          if (left > E && near == null) continue;
          g++;
          c.gtight = left > E;
          c.gpre = this.graphFor(c.fen, cfg, left > E ? near : left);
          c.gpre.catch(() => {});
        }
      }
      if (cfg.prove) {
        for (const c of queue) {
          if (checks >= this.cfg.checks) break;
          if (c.hit || c.wit || c.dag || c.left - 1 <= this.cfg.proveBelow || c.left - 1 <= E) continue;
          checks++;
          c.pre = this.completion(c.fen, cfg, c.left - 1);
          c.pre.catch(() => {});
        }
      }
      const verified = [];
      let vi = 0;
      await Promise.all(this.engines.map(async (engine) => {
        while (vi < queue.length) {
          const c = queue[vi++];
          const ev = await this.evalFen(c.fen, engine);
          this.addEdge(c.line.fen, c.u, c.fen);
          const cost = c.line.cost + edgeCost(c.line.ev, ev);
          const gapExact = this.gapAt(cfg, c.line.moves.length + 1, whiteWin(ev, c.fen));
          verified.push({ ...c, ev, cost, gapExact });
        }
      }));
      this.stats.ms.verify += now() - t;
      t = now();
      for (const v of verified) {
        if (!v.hit) continue;
        if (cfg.main) this.goals.add(key4(v.fen));
        finish([...v.line.moves, v.u], v.cost);
      }
      const live = verified.filter((v) => !v.hit);
      const overBy = (v, n) => (cfg.schedule ? Math.max(0, v.line.moves.length + 1 + n - cfg.natural) : 0);
      const over = (v, wit) => (wit ? overBy(v, wit.length) : 0);
      const scoreOf = (v) => v.cost + rho * v.gapExact + v.pen
        + (v.dag ? this.cfg.muW * overBy(v, v.dist) : v.wit ? this.cfg.muW * over(v, v.wit) : cfg.mu * v.lag + this.cfg.unknownCost * v.fails);
      for (const v of live) { v.fails = v.wit || v.dag ? 0 : v.line.fails; v.score = scoreOf(v); }
      live.sort((a, b) => a.score - b.score);
      const dropped = new Set();
      const settle = (v, f) => {
        if (f?.verdict === 'no') dropped.add(v);
        else if (f?.verdict === 'yes' && (!v.wit || f.line.length < v.wit.length)) v.wit = f.line;
        else if (!v.wit) v.fails++;
      };
      const enter = (v, d) => {
        if (d === 'dead' && !v.gtight) dropped.add(v);
        else if (d === 'dead') return;
        else if (d) { v.dag = d; v.at = d.index.get(key4(v.fen)) ?? 0; v.dist = d.dist[v.at]; v.wit = null; v.fails = 0; }
      };
      for (const v of live) if (v.gpre) { enter(v, await v.gpre); v.gpre = null; v.score = scoreOf(v); }
      for (const v of live) if (v.pre && !v.dag) { settle(v, await v.pre); v.score = scoreOf(v); }
      live.sort((a, b) => a.score - b.score);
      for (const v of live.slice(0, cfg.width + 2)) {
        if (v.pre || v.dag || dropped.has(v)) continue;
        if (E > 0 && v.left - 1 <= E && !v.triedGraph) {
          v.triedGraph = true;
          enter(v, await this.graphFor(v.fen, cfg, v.left - 1));
          if (v.dag || dropped.has(v)) { v.score = scoreOf(v); continue; }
        }
        const left = v.left - 1;
        const stale = v.wit && cfg.schedule && over(v, v.wit) >= this.cfg.recheck;
        if ((v.wit && !stale) || !cfg.prove) continue;
        if (left <= this.cfg.proveBelow) {
          if (v.wit) continue;
          this.stats.proofs++;
          const f = await this.oracle.feasible(v.fen, cfg.target, left, cfg.opts, this.cfg.proveNodes);
          this.check();
          if (f.ok && f.feasibility.verdict === 'no') dropped.add(v);
          else if (f.ok && f.feasibility.verdict === 'yes') v.wit = f.feasibility.line;
        } else if (checks < this.cfg.checks) {
          checks++;
          settle(v, await this.completion(v.fen, cfg, left));
        }
        v.score = scoreOf(v);
      }
      const ranked = live.filter((v) => !dropped.has(v)).sort((a, b) => a.score - b.score);
      const width = cfg.width + (ranked.length && ranked.every((v) => v.dag) ? this.cfg.dagWidth : 0);
      const next = ranked.slice(0, width).map((v) => make(v, v.wit, v.fails));
      if (!next.some(ends)) {
        const a = ranked.filter((v) => v.wit || v.dag).sort((x, y) => x.cost - y.cost)[0];
        if (a) {
          if (next.length >= width) next.pop();
          next.push(make(a, a.wit, 0));
        }
      }
      beam = next;
      this.stats.ms.select += now() - t;
      this.stats.plies++;
      cfg.onPly?.(ply + 1);
      this.debug?.({ ply: ply + 1, lmax: cfg.lmax, natural: cfg.natural, cands: cands.length, verified: verified.length, beam: next.length,
        finished: finished.length, checks, withWit: next.filter((l) => l.wit).length,
        top: next.slice(0, 3).map((l) => `${l.moves[l.moves.length - 1]}:${l.cost.toFixed(2)}/lag${l.lag.toFixed(1)}/gap${(l.gap ?? 0).toFixed(0)}/${l.dag ? 'g' + l.dag.dist[l.at] : l.wit ? 'w' + l.wit.length : 'f' + l.fails}`).join(' ') });
    }
    finished.sort((a, b) => a.cost / a.plies - b.cost / b.plies);
    return finished;
  }

  async beam({ pace, width, startEv, deadline, pass }) {
    const natural = this.naturalPlies(pace);
    const lmax = Math.min(200, this.maxLen(), Math.max(this.minPlies + 4, natural + this.cfg.overrun, this.rootWit?.length ?? 0));
    this.lmax = lmax;
    this.stats.passes++;
    const book = pass % this.cfg.bookEvery === 0;
    const fits = book ? (this.prefixes || []).filter((p) => p.moves.length < lmax && p.lb <= lmax - p.moves.length) : [];
    const prefix = fits.length ? fits[Math.floor(pass / this.cfg.bookEvery) % fits.length] : null;
    const rootWit = prefix ? null : await this.rootWitness(lmax);
    const aim = prefix ? Math.min(natural, prefix.moves.length + Math.ceil(1.15 * prefix.lb) + 2) : natural;
    const res = await this.beamSearch({
      mu: this.cfg.mu, width, deadline, start: this.start, startEv, target: this.target, opts: this.opts,
      lmax: prefix ? Math.min(lmax, aim + this.cfg.overrun) : lmax, natural: aim, root: this.root, schedule: true, prove: true, targetWin: this.targetWin, rootWit, taboo: pass > 0 && !prefix, main: true,
      book, prefix,
      onPly: (ply) => this.progress({ phase: 'beam', pass: pass + 1, ply, maxPly: lmax }),
    });
    let n = 0;
    let best = null;
    for (const g of res) {
      if (n >= 3) break;
      const got = await this.adopt(g.moves, null, { origin: prefix ? 'book-pass' : 'pass' });
      if (got) { n++; if (!best || got.score > best.score) best = got; }
    }
    if (best) best.moves.slice(0, this.cfg.tabooPlies).forEach((u, i) => {
      const k = `${i % 2}:${u}`;
      this.taboo.set(k, (this.taboo.get(k) || 0) + 1);
    });
  }

  async merge() {
    const startK = key4(this.start);
    if (!this.goals.size || !this.cache.peek(this.start)) return null;
    const maxLen = Math.max(0, ...this.games.map((g) => g.moves.length), this.lmax || 0) + 4;
    let level = new Map([[startK, { cost: 0, prev: null, u: null }]]);
    const levels = [level];
    let best = null;
    for (let k = 1; k <= maxLen && level.size; k++) {
      const next = new Map();
      for (const [a, st] of level) {
        const edges = this.graph.get(a);
        if (!edges) continue;
        const evA = this.cache.peek(this.fenOf.get(a));
        if (!evA) continue;
        for (const [u, toFen] of edges) {
          const evB = this.cache.peek(toFen);
          if (!evB) continue;
          const b = key4(toFen);
          const cost = st.cost + edgeCost(evA, evB);
          const cur = next.get(b);
          if (!cur || cost < cur.cost) next.set(b, { cost, prev: a, u });
        }
      }
      levels.push(next);
      for (const [b, st] of next) if (this.goals.has(b) && (!best || st.cost / k < best.mean)) best = { mean: st.cost / k, k, key: b };
      level = new Map([...next].filter(([b]) => !this.goals.has(b)));
    }
    if (!best) return null;
    const moves = [];
    let key = best.key;
    for (let k = best.k; k > 0; k--) {
      const st = levels[k].get(key);
      moves.push(st.u);
      key = st.prev;
    }
    moves.reverse();
    const g = await this.adopt(moves, null, { origin: 'merge' });
    if (g) this.stats.merged++;
    return g;
  }

  async repairAll(deadline) {
    const done = new Set();
    while (now() < deadline && !this.cancelled) {
      const g = this.games.filter((x) => !done.has(x)).sort((a, b) => b.score - a.score)[0];
      if (!g) break;
      done.add(g);
      const better = await this.repair(g, deadline);
      if (better && better !== g) done.add(better);
    }
  }

  async repair(game, deadline) {
    const tried = new Set();
    let g = game;
    const better = async (moves) => {
      const fens = [this.start];
      for (const u of moves) fens.push(this.after(fens[fens.length - 1], u));
      const grade = await this.scoreGame(fens);
      if (!(grade.score > g.score + 0.05)) return false;
      const ng = await this.adopt(moves, g, { origin: g.origin.startsWith('repair') ? g.origin : 'repair:' + g.origin });
      if (!ng) return false;
      g = ng;
      this.stats.repaired++;
      return true;
    };
    let improved = true;
    while (improved && now() < deadline && !this.cancelled) {
      improved = false;
      const weak = g.grade.per.map((p, k) => ({ k, acc: p.acc })).filter((x) => x.acc < 85);
      if (weak.length) {
        const k = weak[0].k;
        for (const back of [4, 10]) {
          if (now() > deadline) break;
          const fits = Math.floor((0.85 * (deadline - now())) / this.plyMs());
          const i = Math.max(0, k - back, g.moves.length - fits);
          if (i > k) break;
          const id = `suffix|${g.moves.slice(0, i).join(' ')}`;
          if (tried.has(id)) continue;
          tried.add(id);
          this.progress({ phase: 'repair', move: k + 1, plies: g.moves.length });
          const tail = await this.suffix(g, i, deadline);
          if (tail && await better([...g.moves.slice(0, i), ...tail])) { improved = true; break; }
        }
        if (improved) continue;
      }
      for (const { k } of weak.sort((a, b) => a.acc - b.acc)) {
        if (now() > deadline) break;
        for (const [back, fwd, extra] of [[3, 3, 0], [4, 4, 2], [6, 2, 2], [5, 5, 2], [8, 3, 2]]) {
          if (now() > deadline) break;
          const n = g.moves.length;
          const i = Math.max(0, k - back), j = Math.min(n, k + 1 + fwd);
          const id = `${g.moves.slice(0, j).join(' ')}|${i}|${extra}`;
          if (tried.has(id)) continue;
          tried.add(id);
          this.progress({ phase: 'repair', move: k + 1, plies: n });
          const ex = await this.exhaustWindow(g, i, j, extra, deadline);
          if (ex && typeof ex === 'object' && ex.score > g.score + 0.05) { g = ex; this.stats.repaired++; improved = true; break; }
          if (ex === 'done') continue;
          const seg = await this.window(g, i, j, extra, deadline);
          if (seg && await better([...g.moves.slice(0, i), ...seg, ...g.moves.slice(j)])) { improved = true; break; }
        }
        if (improved) break;
      }
    }
    return g;
  }

  async exhaustWindow(g, i, j, extra, deadline) {
    if (!this.cfg.exhaustMax) return null;
    const last = j === g.moves.length;
    const cfg = { target: last ? this.target : g.fens[j], opts: last ? this.opts : {} };
    const len = Math.min(j - i + extra, this.maxLen() - i - (g.moves.length - j));
    if (len < 1) return null;
    const d = await this.graphFor(g.fens[i], cfg, len);
    if (!d || d === 'dead' || d.fens.length > this.cfg.exhaustMax) return null;
    const todo = d.fens.filter((f) => !this.cache.peek(f));
    if (now() + (todo.length * this.evalTime()) / this.engines.length > deadline) return null;
    let qi = 0;
    await Promise.all(this.engines.map(async (engine) => {
      while (qi < todo.length && now() < deadline) await this.evalFen(todo[qi++], engine);
    }));
    if (todo.some((f) => !this.cache.peek(f))) return null;
    this.stats.exhausted = (this.stats.exhausted || 0) + 1;
    const ev = d.fens.map((f) => this.cache.peek(f));
    for (let a = 0; a < d.fens.length; a++) for (const k of d.kids[a]) this.addEdge(d.fens[a], k.u, d.fens[k.to]);
    if (last) for (const gi of d.goal) this.goals.add(key4(d.fens[gi]));
    const src = d.index.get(key4(g.fens[i])) ?? 0;
    let level = new Map([[src, { cost: 0, prev: null, u: null }]]);
    const levels = [level];
    const cands = [];
    for (let k = 1; k <= len && level.size; k++) {
      const next = new Map();
      for (const [a, st] of level) {
        for (const kid of d.kids[a]) {
          if (d.dist[kid.to] > len - k) continue;
          const cost = st.cost + edgeCost(ev[a], ev[kid.to]);
          const cur = next.get(kid.to);
          if (!cur || cost < cur.cost) next.set(kid.to, { cost, prev: a, u: kid.u });
        }
      }
      levels.push(next);
      for (const [b, st] of next) if (d.goal.has(b)) cands.push({ k, b, cost: st.cost });
      level = new Map([...next].filter(([b]) => !d.goal.has(b)));
    }
    const tail = last ? [] : g.moves.slice(j);
    let best = null;
    for (const c of cands) {
      const seg = [];
      let b = c.b;
      for (let k = c.k; k > 0; k--) { const st = levels[k].get(b); seg.push(st.u); b = st.prev; }
      seg.reverse();
      const moves = [...g.moves.slice(0, i), ...seg, ...tail];
      if (moves.join(' ') === g.moves.join(' ') || moves.length > this.maxLen()) continue;
      const fens = [this.start];
      for (const u of moves) fens.push(this.after(fens[fens.length - 1], u));
      const grade = await this.scoreGame(fens);
      if (!best || grade.score > best.score) best = { moves, score: grade.score };
    }
    if (!best || !(best.score > g.score + 0.05)) return 'done';
    const ng = await this.adopt(best.moves, g, { origin: g.origin.startsWith('repair') ? g.origin : 'repair:' + g.origin });
    return ng || 'done';
  }

  plyMs() {
    const ms = this.stats.ms;
    return this.stats.plies ? (ms.expand + ms.verify + ms.select) / this.stats.plies : 1000;
  }

  async suffix(g, i, deadline) {
    const start = g.fens[i];
    const rb = await this.oracle.bounds(start, this.target, this.opts);
    if (!rb.ok) return null;
    const b = rb.bounds;
    const natural = g.moves.length - i;
    const lmax = Math.min(natural + this.cfg.overrun, this.maxLen() - i);
    if (lmax < 1) return null;
    const res = await this.beamSearch({
      mu: this.cfg.mu, width: this.cfg.width + 2, deadline, start, startEv: await this.evalFen(start, this.engines[0]),
      target: this.target, opts: this.opts, lmax, natural,
      root: { work: b.work ?? 0, w: b.white_work ?? 0, b: b.black_work ?? 0 }, schedule: true, prove: true,
      targetWin: this.targetWin, rootWit: g.moves.slice(i), main: true, book: true,
    });
    const old = g.moves.slice(i).join(' ');
    return res.find((r) => r.moves.join(' ') !== old)?.moves || null;
  }

  async window(g, i, j, extra, deadline) {
    const start = g.fens[i];
    const last = j === g.moves.length;
    const target = last ? this.target : g.fens[j];
    const opts = last ? this.opts : {};
    extra = Math.min(extra, Math.max(0, this.maxLen() - g.moves.length));
    const startEv = await this.evalFen(start, this.engines[0]);
    const oldCost = g.grade.per.slice(i, j).reduce((a, p) => a + moveCost(p.acc), 0);
    const targetWin = last ? this.targetWin : whiteWin(await this.evalFen(target, this.engines[0]), target);
    const res = await this.beamSearch({
      mu: 0, width: 5, deadline, start, startEv, target, opts, lmax: j - i + extra,
      rankLines: 6, schedule: false, prove: true, targetWin, rootWit: g.moves.slice(i, j),
    });
    const old = g.moves.slice(i, j).join(' ');
    const best = res.find((r) => r.moves.join(' ') !== old);
    if (!best || best.cost / best.plies >= oldCost / (j - i) - 0.01) return null;
    return best.moves;
  }
}
