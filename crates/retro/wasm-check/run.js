// node run.js : runs a few cases through the WebAssembly build and prints timing.
const { solve_json } = require('./pkg/retro_wasm_check.js');
const cases = [
  ['italian O-O (8)', null, 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 w kq - 6 5', 'shortest', 5000],
  ['gen20 (16)', null, 'r3kbnr/ppp1p1pp/2n5/5b2/B1P1p2P/1P1q4/P2P1P2/RNBQK1NR w KQk - 1 11', 'shortest', 6000],
  ['gen30 (28)', null, 'rn1q1br1/2pk1n2/p2p2p1/P2P1p1p/1pP1p1bP/1P1BP3/1B1NNPP1/R1Q1K2R w KQ - 0 16', 'shortest', 8000],
  ['gen40 beam', null, '2rqkbnr/5ppp/p3p3/n2pP2P/1pb3P1/P5RN/1PP2P2/R1BQK3 w Qk - 2 21', 'shortest', 8000],
  ['realistic qgd', null, 'rn1qk2r/p1p1bpp1/1p2pn1p/3p4/2PP3B/2N1PN2/PP3PPP/R2QKB1R w KQkq - 0 8', 'realistic', 5000],
  ['impossible', null, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1', 'shortest', 1000],
  ['bad fen', null, 'not a fen', 'shortest', 1000],
];
for (const [name, start, target, mode, ms] of cases) {
  const t = Date.now();
  const out = JSON.parse(solve_json(JSON.stringify({ start_fen: start, target_fen: target, mode, max_solutions: 5, time_limit_ms: ms })));
  const dt = Date.now() - t;
  if (out.error) { console.log(`${name.padEnd(16)} ${dt}ms error: ${out.error}`); continue; }
  console.log(`${name.padEnd(16)} ${String(dt).padStart(6)}ms status=${out.status} plies=${out.shortest_plies} proven=${out.proven_shortest} count=${out.shortest_game_count} nodes=${out.nodes} n=${out.solutions.length} live=${out.live_solutions} calls=${out.progress_calls}`);
}
