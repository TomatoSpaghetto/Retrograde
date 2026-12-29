import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [out, ...files] = process.argv.slice(2);
if (!out || !files.length) { console.error('usage: node tools/build-openings.mjs out.json a.tsv b.tsv c.tsv d.tsv e.tsv'); process.exit(1); }

const W = await import(path.join(HERE, '../site/pkg/web.js'));
await W.default({ module_or_path: fs.readFileSync(path.join(HERE, '../site/pkg/web_bg.wasm')) });
const { fnv } = await import(path.join(HERE, '../site/js/book.js'));
const key4 = (fen) => fen.split(' ').slice(0, 4).join(' ');

const byKey = new Map();
const byHash = new Map();
let rows = 0, same = 0;
for (const file of files) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(1)) {
    const [eco, name, pgn] = line.split('\t');
    if (!eco || !name || !pgn) continue;
    const r = JSON.parse(W.parse_game(pgn));
    if (!r.ok || r.error || !r.moves.length) { console.error('could not read', eco, name, r.error || ''); continue; }
    rows++;
    const k = key4(r.moves[r.moves.length - 1].fen);
    const prev = byKey.get(k);
    if (prev) { same++; if (prev.plies <= r.moves.length) continue; }
    byKey.set(k, { v: `${eco}|${name}`, plies: r.moves.length });
  }
}
const positions = {};
for (const [k, x] of byKey) {
  const h = fnv(k).toString(36);
  if (byHash.has(h) && byHash.get(h) !== k) { console.error('hash clash', k, byHash.get(h)); process.exit(1); }
  byHash.set(h, k);
  positions[h] = x.v;
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ about: `Opening names from lichess-org/chess-openings (CC0): ${rows} named lines, ${byKey.size} positions, matched by position so that transpositions are named too.`, positions }));
console.error(`${rows} lines, ${byKey.size} positions (${same} reached by more than one line), ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
