import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup, NodeOracle, SITE, book as loadBook } from './node-env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; };
const multi = (name) => args.flatMap((a, i) => (a === '--' + name ? [args[i + 1]] : []));

const { W } = await setup();
const book = process.argv.includes('--nobook') ? null : await loadBook();
const { GuidedSearch } = await import(path.join(SITE, 'js/guide.js'));
const { Grader } = await import(path.join(SITE, 'js/grader.js'));
const { EvalCache } = await import(path.join(SITE, 'js/evals.js'));

const settings = {};
for (const kv of multi('set')) {
  const [k, v] = kv.split('=');
  settings[k] = v.includes(',') ? v.split(',').map(Number) : v === 'true' ? true : v === 'false' ? false : Number(v);
}

const splitPgn = (text) => text.split(/\r?\n(?=\[Event )/).map((g) => g.trim()).filter((g) => g.startsWith('[Event'));

const specs = multi('games');
if (!specs.length) specs.push(path.join(HERE, 'games.pgn') + ':all');
const games = [];
for (const spec of specs) {
  const [file, sel = 'all'] = spec.split(':');
  const all = splitPgn(fs.readFileSync(file, 'utf8'));
  const idx = sel === 'all' ? all.map((_, i) => i + 1) : sel.split(',').map(Number);
  for (const i of idx) {
    const r = JSON.parse(W.parse_game(all[i - 1]));
    if (!r.ok) { console.error('skipping', file, i, r.error); continue; }
    const h = r.headers || {};
    const who = (s) => (s || '?').split(/[ ,]/)[0];
    games.push({ name: `${who(h.White)}–${who(h.Black)} ${(h.Date || '').slice(0, 4)}${h.Round ? ' r' + h.Round : ''}`, start: r.start_fen, moves: r.moves });
  }
}
const plies = opt('plies', '20,30,40').split(',').map(Number);
const only = opt('only', null)?.split(',').map((x) => x.split('@').map(Number)) ?? null;
const hint = args.includes('--hint');
const seedReal = args.includes('--seed-real');
const cacheFile = path.join(HERE, 'out/solver-cache.json');
fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
let solverCache = {};
try { if (!args.includes('--fresh-solver')) solverCache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
const seconds = +opt('time', 60);
const outFile = opt('out', null);

const cache = new EvalCache();
const grader = new Grader(cache);
const oracle = new NodeOracle(W);
const after = (fen, u) => JSON.parse(W.apply_uci(fen, u)).fen;
const replay = (start, uci) => { const f = [start]; for (const u of uci) f.push(after(f[f.length - 1], u)); return f; };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const rows = [];
const fmt = (x) => (x == null ? '  –  ' : x.toFixed(1).padStart(5));

console.log(`${seconds}s per position, settings ${JSON.stringify(settings)}`);
console.log('game                         ply  real  solver  guided (W/B)        bl mi   len games  sec');
for (const [gi, g] of games.entries()) {
  for (const p of only ? only.filter(([i]) => i === gi + 1).map(([, q]) => q) : plies) {
    if (g.moves.length < p) continue;
    const target = g.moves[p - 1].fen;
    const real = await grader.grade([g.start, ...g.moves.slice(0, p).map((m) => m.fen)]);
    const t0 = performance.now();
    const chk = JSON.parse(W.retro_check('', target, '{}'));
    const minPlies = chk.reachability?.lower_bound_plies ?? 0;
    let solverGames = [];
    let shortestPlies = null;
    const ck = `${target}|${seconds}`;
    if (solverCache[ck]) ({ solverGames, shortestPlies } = structuredClone(solverCache[ck]));
    else {
      for (const [mode, ms] of [['shortest', clamp(seconds * 250, 3000, 90000)], ['realistic', clamp(seconds * 150, 3000, 45000)]]) {
        const req = { start_fen: null, target_fen: target, mode, max_solutions: 20, time_limit_ms: ms, match_opts: {} };
        const rep = JSON.parse(W.retro_solve(JSON.stringify(req), () => true));
        if (!rep.ok) continue;
        if (mode === 'shortest') shortestPlies = rep.report.shortest_plies ?? null;
        for (const s of rep.report.solutions) solverGames.push({ uci: s.uci, kind: mode });
      }
      solverCache[ck] = { solverGames, shortestPlies };
      fs.writeFileSync(cacheFile, JSON.stringify(solverCache));
    }
    const tSolver = (performance.now() - t0) / 1000;
    for (const s of solverGames) s.grade = await grader.grade(replay(g.start, s.uci));
    const bestSolver = solverGames.reduce((m, s) => (s.grade.score > (m?.grade.score ?? -1) ? s : m), null);
    const seeds = [...solverGames.filter((s) => s.kind === 'realistic'), ...solverGames.filter((s) => s.kind === 'shortest')]
      .sort((a, b) => b.grade.score - a.grade.score).slice(0, 4).map((s) => s.uci);
    const guides = seedReal ? [g.moves.slice(0, p).map((m) => m.u)] : [];
    const gs = new GuidedSearch({ engines: 2, cache, oracle, settings, book });
    const tg = performance.now();
    const found = await gs.run({ start: g.start, target, deadline: tg + seconds * 750, minPlies, knownPlies: shortestPlies, seeds, guides, after, lengthHint: hint ? p : null });
    const sec = (performance.now() - t0) / 1000;
    for (const e of gs.engines) e.terminate();
    const best = found.filter((x) => !x.seed)[0] || null;
    const bestAll = found[0] || null;
    const row = {
      game: g.name, ply: p, real: real.score, solver: bestSolver?.grade.score ?? null,
      best: best?.score ?? null, white: best?.grade.white ?? null, black: best?.grade.black ?? null,
      blunders: best?.grade.blunders ?? null, mistakes: best?.grade.mistakes ?? null,
      plies: best?.moves.length ?? null, games: found.filter((x) => !x.seed).length, sec, tSolver,
      shortestPlies, stats: gs.stats, origin: best?.origin ?? null, bestAll: bestAll?.score ?? null,
      byOrigin: Object.fromEntries([...new Set(found.map((x) => x.origin))].map((o) => [o, Math.max(...found.filter((x) => x.origin === o).map((x) => x.score))])),
      moves: best ? best.moves.join(' ') : null,
    };
    rows.push(row);
    console.log(`${g.name.slice(0, 28).padEnd(28)} ${String(p).padStart(3)} ${fmt(row.real)}  ${fmt(row.solver)}  ${fmt(row.best)} (${fmt(row.white)}/${fmt(row.black)}) ${String(row.blunders ?? '-').padStart(3)}${String(row.mistakes ?? '-').padStart(3)} ${String(row.plies ?? '-').padStart(5)} ${String(row.games).padStart(5)} ${sec.toFixed(0).padStart(4)}`);
    if (outFile) fs.writeFileSync(outFile, JSON.stringify({ settings, seconds, rows }, null, 1));
  }
}
const ok = rows.filter((r) => r.best != null);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
console.log(`\nguided found a game for ${ok.length}/${rows.length}; mean guided ${mean(ok.map((r) => r.best)).toFixed(1)}, solver ${mean(rows.map((r) => r.solver ?? 0)).toFixed(1)}, real ${mean(rows.map((r) => r.real)).toFixed(1)}; guided with no blunders: ${ok.filter((r) => r.blunders === 0).length}`);
grader.engine.terminate();
process.exit(0);
