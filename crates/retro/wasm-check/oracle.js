// node oracle.js : Najdorf walk through the WebAssembly oracle.
const w = require('./pkg/retro_wasm_check.js');
const target = require('./fens.json').slice(-1)[0];
const line = ['e2e4','c7c5','g1f3','d7d6','d2d4','c5d4','f3d4','g8f6','b1c3','a7a6','c1e3','e7e5','d4b3','c8e6','f2f3','f8e7','d1d2','e8g8','e1c1','b8d7','g2g4','b7b5','g4g5','b5b4'];
// Build FENs along the line using the oracle itself (child fens aren't returned, so replay via feasible line from start).
let t = performance.now();
const full = JSON.parse(w.feasible_within_json('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', target, 24, 5000000));
console.log('feasible_within(start, <=24):', full.verdict, full.plies, (performance.now()-t).toFixed(1)+'ms', full.nodes, 'nodes');
const fens = require('./fens.json');
const cb = [], fw = [];
for (let i = 0; i < fens.length - 1; i++) {
  t = performance.now(); JSON.parse(w.children_bounds_json(fens[i], target)); cb.push(performance.now() - t);
  t = performance.now(); const f = JSON.parse(w.feasible_within_json(fens[i+1], target, 23 - i, 200000)); fw.push(performance.now() - t);
  if (f.verdict === 'no') console.log('unexpected no at', i);
}
const st = v => { v.sort((a,b)=>a-b); return `median ${v[v.length>>1].toFixed(2)}ms max ${v[v.length-1].toFixed(1)}ms`; };
console.log('children_bounds', st(cb), '| feasible_within', st(fw));
