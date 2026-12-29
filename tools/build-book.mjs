import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLIES = 30;
const MIN = 3;
const [out, ...files] = process.argv.slice(2);
if (!out || !files.length) { console.error('usage: node tools/build-book.mjs out.json games.pgn ...'); process.exit(1); }

const W = await import(path.join(HERE, '../site/pkg/web.js'));
await W.default({ module_or_path: fs.readFileSync(path.join(HERE, '../site/pkg/web_bg.wasm')) });
const START = W.start_fen();
const key4 = (fen) => fen.split(' ').slice(0, 4).join(' ');

const counts = new Map();
let games = 0, skipped = 0;
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const g of text.split(/\r?\n(?=\[Event )/)) {
    if (!g.startsWith('[Event') || /\[(FEN|SetUp|Variant) /.test(g)) { skipped++; continue; }
    const head = g.indexOf('\n\n');
    const body = head < 0 ? '' : g.slice(head + 2).replace(/\{[^}]*\}/g, ' ').slice(0, 600);
    const r = JSON.parse(W.parse_game(body));
    if (!r.ok || !r.moves?.length || key4(r.start_fen) !== key4(START)) { skipped++; continue; }
    games++;
    let fen = START;
    for (const m of r.moves.slice(0, PLIES)) {
      const k = key4(fen);
      let mv = counts.get(k);
      if (!mv) counts.set(k, (mv = new Map()));
      mv.set(m.u, (mv.get(m.u) || 0) + 1);
      fen = m.fen;
    }
    if (games % 20000 === 0) console.error(`${games} games, ${counts.size} positions`);
  }
}
function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
const PROMO = { '': 0, n: 1, b: 2, r: 3, q: 4 };
const sq = (s) => (s.charCodeAt(0) - 97) + 8 * (s.charCodeAt(1) - 49);
const encodeMove = (u) => sq(u.slice(0, 2)) | (sq(u.slice(2, 4)) << 6) | (PROMO[u.slice(4)] << 12);

if (!out.endsWith('.debug.json')) {
  const recs = [];
  for (const [k, mv] of counts) {
    const h = fnv(k);
    for (const [u, n] of mv) if (n >= MIN) recs.push([h, encodeMove(u), Math.min(n, 65535)]);
  }
  recs.sort((a, b) => a[0] - b[0] || b[2] - a[2]);
  const buf = Buffer.alloc(16 + recs.length * 8);
  buf.write('RBK1', 0, 'ascii');
  buf.writeUInt32LE(recs.length, 4);
  buf.writeUInt32LE(games, 8);
  buf.writeUInt16LE(PLIES, 12);
  recs.forEach(([h, m, n], i) => { buf.writeUInt32LE(h, 16 + i * 8); buf.writeUInt16LE(m, 20 + i * 8); buf.writeUInt16LE(n, 22 + i * 8); });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (out.endsWith('.bin')) fs.writeFileSync(out, buf);
  else {
    const about = `Moves played in ${games} games between players rated 2600+ (rozim/ChessData mega2600), first ${PLIES} plies, moves seen at least ${MIN} times.`;
    fs.writeFileSync(out, JSON.stringify({ about, format: 'RBK1', base64: buf.toString('base64') }));
  }
  console.error(`${games} games (${skipped} skipped); ${recs.length} moves; ${(fs.statSync(out).size / 1e6).toFixed(2)} MB`);
  process.exit(0);
}

const pos = {};
let kept = 0, entries = 0;
for (const [k, mv] of counts) {
  const list = [...mv].filter(([, n]) => n >= MIN).sort((a, b) => b[1] - a[1]);
  if (!list.length) continue;
  pos[k] = list.map(([u, n]) => `${u}:${n}`).join(',');
  kept++;
  entries += list.length;
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ about: `Moves played in ${games} games between players rated 2600+, first ${PLIES} plies, moves seen at least ${MIN} times.`, plies: PLIES, games, positions: pos }));
console.error(`${games} games (${skipped} skipped); ${kept} positions, ${entries} moves kept; ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
