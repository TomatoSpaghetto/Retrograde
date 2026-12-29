import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup, NodeOracle, SITE, book as loadBook } from './node-env.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const { W } = await setup();
const book = process.argv.includes('--nobook') ? null : await loadBook();
const { GuidedSearch } = await import(path.join(SITE, 'js/guide.js'));
const { Grader } = await import(path.join(SITE, 'js/grader.js'));
const { EvalCache } = await import(path.join(SITE, 'js/evals.js'));
const all = fs.readFileSync(path.join(HERE, 'games.pgn'), 'utf8').split(/\n(?=\[Event )/);
const targets = opt('targets', '1:24,2:24,3:24,4:24').split(',').map((t) => t.split(':').map(Number));
const configs = JSON.parse(opt('configs', '[{}]'));
const secs = +opt('time', 40);
const hint = args.includes('--hint');
const fresh = args.includes('--fresh');
let cache = new EvalCache();
const grader = new Grader(cache);
const oracle = new NodeOracle(W);
const after = (fen, u) => JSON.parse(W.apply_uci(fen, u)).fen;
const table = configs.map(() => []);
for (const [gi, ply] of targets) {
  const g = JSON.parse(W.parse_game(all[gi - 1]));
  const target = g.moves[ply - 1].fen;
  const real = await grader.grade([g.start_fen, ...g.moves.slice(0, ply).map((m) => m.fen)]);
  const minPlies = JSON.parse(W.retro_check('', target, '{}')).reachability.lower_bound_plies;
  const line = [`g${gi}@${ply} real ${real.score.toFixed(1)}`];
  for (let ci = 0; ci < configs.length; ci++) {
    if (fresh) cache = new EvalCache();
    const gs = new GuidedSearch({ engines: 2, cache, oracle, settings: configs[ci], book });
    const t0 = performance.now();
    const found = await gs.run({ start: g.start_fen, target, deadline: t0 + secs * 1000, minPlies, lengthHint: hint ? ply : null, after });
    const sec = (performance.now() - t0) / 1000;
    for (const e of gs.engines) e.terminate();
    const best = found[0];
    table[ci].push(best ? best.score : 0);
    line.push(`c${ci}: ${best ? best.score.toFixed(1) : '  -- '}${best ? `/${best.grade.blunders}bl${best.grade.mistakes}mi/${best.moves.length}p` : ''} n${found.length} p${gs.stats.passes} m${gs.stats.merged} r${gs.stats.repaired} ${sec.toFixed(0)}s`);
  }
  console.log(line.join(' | '));
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
configs.forEach((c, i) => console.log(`c${i} ${JSON.stringify(c)}: mean ${mean(table[i]).toFixed(1)} min ${Math.min(...table[i]).toFixed(1)}`));
grader.engine.terminate();
process.exit(0);
