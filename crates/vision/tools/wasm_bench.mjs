// node tools/wasm_bench.mjs <wasm> <raw-rgba-file> <w> <h> [runs]
import { readFileSync } from 'node:fs';
const [wasmPath, rawPath, w, h, runs = '5'] = process.argv.slice(2);
const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const ex = instance.exports;
const raw = readFileSync(rawPath);
const ptr = ex.vision_alloc(raw.length);
new Uint8Array(ex.memory.buffer, ptr, raw.length).set(raw);
const out = ex.vision_alloc(128);
const times = [];
let s = '';
for (let i = 0; i < +runs; i++) {
  const t = performance.now();
  const n = ex.vision_read(ptr, +w, +h, out);
  times.push(performance.now() - t);
  s = Buffer.from(new Uint8Array(ex.memory.buffer, out, n)).toString();
}
console.log(s, 'ms per read:', times.map(t => t.toFixed(0)).join(' '));
