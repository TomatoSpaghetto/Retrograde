import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../site');
const W = await import(path.join(SITE, 'pkg/web.js'));
await W.default({ module_or_path: fs.readFileSync(path.join(SITE, 'pkg/web_bg.wasm')) });
const { mateName } = await import(path.join(SITE, 'js/mates.js'));
const { openingTrail } = await import(path.join(SITE, 'js/opening-names.js'));
const names = new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(SITE, 'book/openings.json'), 'utf8')).positions));

const MATES = [
  ['killBox', '8/4k3/1p3R2/p7/8/q1P4P/P1P3P1/1Kr5 w - - 0 54'],
  ['triangle', '7k/6p1/2Q4p/p7/8/P1N3P1/5q1r/3R2K1 w - - 2 35'],
  ['vukovic', '7k/p1P1N2p/6p1/8/1P6/5pnP/6r1/2R3K1 w - - 0 44'],
  ['pillsbury', '7k/3P2p1/7p/4b3/8/7P/6P1/4r2K w - - 0 48'],
  ['smothered', '8/1p3k1p/6p1/p2N1p2/1P6/P7/5nPP/2R3RK w - - 1 40'],
  ['backRank', 'k7/1p4Q1/7p/p7/2P5/8/5PPP/4r1K1 w - - 0 32'],
  ['anastasia', '6k1/R6p/4N1p1/8/P6P/4n1PK/8/7r w - - 5 35'],
  ['arabian', '2k5/B6R/8/P1N5/8/5n2/8/6rK w - - 0 45'],
  ['hook', '6k1/6p1/7p/5p2/3Nn3/1P2PK1P/P4rP1/R7 w - - 4 36'],
  ['boden', '4r1k1/pp3p1p/1n4p1/8/4P1b1/1Bb3N1/P1P2BPP/4KR2 w - - 7 23'],
  ['doubleBishop', '4k3/7Q/4p1p1/p3b3/8/1P1b4/P7/K7 w - - 0 48'],
  ['dovetail', '4Q3/6k1/6P1/3q4/4KP1N/1b2P3/8/8 w - - 3 90'],
  ['swallowsTail', '8/6p1/R3P2p/1p1p2k1/6q1/1p4K1/1P3Q1P/8 w - - 3 46'],
  ['epaulette', '1k6/8/R1Q1p3/1N2p3/2P5/3PKP1P/6r1/4r3 w - - 6 41'],
  ['opera', '8/4k3/8/p6p/3pBb1P/1P1P3K/P6r/8 w - - 0 42'],
  ['morphy', '8/8/1R6/1p1b2r1/3B4/P1P4k/8/7K w - - 2 46'],
  ['corner', 'R7/7k/4R3/2b5/6P1/1P4nP/P3r3/5K2 w - - 7 38'],
  ['balestra', '2Q5/4p2p/6k1/3p4/6P1/3bB1qP/P7/R4K2 w - - 3 27'],
  ['blindSwine', '2R3R1/p7/5p2/P4k2/1P3B1p/5K2/4rr2/8 w - - 2 42'],
  ['ladder', '8/3N4/4k3/4N3/8/8/7r/r1KR4 w - - 12 83'],
  ['pawn', '5r1k/7r/4R3/p7/3P1pp1/P4bK1/B4P2/2R5 w - - 0 36'],
  ['lolli', '5r2/p1p5/7p/3R2p1/3Q2P1/5p2/PP3PqB/2k3K1 w - - 7 36'],
  ['greco', '6Q1/1R6/3b3k/6p1/8/8/6P1/2q4K w - - 6 76'],
  ['damiano', '3k4/3n4/2b4p/8/5P2/p3Q1P1/PqP4P/K5R1 w - - 1 38'],
  ['fools', 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'],
  ['scholars', 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4'],
  ['kq', '7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'],
  ['kr', 'R5k1/8/6K1/8/8/8/8/8 b - - 0 1'],
  ['bn', '7k/8/5BKN/8/8/8/8/8 b - - 0 1'],
  ['bb', '7k/5K2/8/4BB2/8/8/8/8 b - - 0 1'],
  [null, '6k1/5ppp/8/8/8/8/5PPP/R5K1 b - - 0 1'],
];

const OPENINGS = [
  ['1.e4c52.Nf3e63.Nc3a64.d4cxd45.Nxd4Qc7', [[1, "B00 King's Pawn Game"], [2, 'B20 Sicilian Defense'], [4, 'B40 Sicilian Defense: French Variation'], [6, '~B40 Sicilian Defense: French Variation'], [9, 'B43 Sicilian Defense: Kan Variation, Knight Variation'], [10, '~B43 Sicilian Defense: Kan Variation, Knight Variation']]],
  ['1. e4 e5 2. Nf3 Nc6 3. Bb5', [[5, 'C60 Ruy Lopez']]],
  ['1. d4 d5 2. c4 e6', [[4, "D30 Queen's Gambit Declined"]]],
  ['1. e4 e5 2. Nf3 Nc6 3. Bc4 Nd4 4. Nxe5 Qg5 5. Nxf7 Qxg2 6. Rf1 Qxe4+ 7. Be2 Nf3#', [[6, 'C50 Italian Game: Blackburne-Kostić Gambit']], 'smothered'],
];

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log('✗', what); } };
for (const [want, fen] of MATES) {
  const got = mateName(fen)?.id ?? null;
  if (want) check(JSON.parse(W.position_info(fen)).outcome?.kind === 'checkmate', `${want}: the test position isn't checkmate`);
  check(got === want, `${want ?? 'no pattern'}: got ${got}`);
}
console.log(`${MATES.length} checkmates named`);
for (const [text, stops, mate] of OPENINGS) {
  const g = JSON.parse(W.parse_game(text));
  check(g.ok && !g.error, `could not read ${text}: ${g.error}`);
  const trail = openingTrail(names, [g.start_fen, ...g.moves.map((m) => m.fen)]);
  for (const [ply, want] of stops) {
    const o = trail[ply];
    const got = o ? `${o.exact ? '' : '~'}${o.eco} ${o.name}` : '-';
    check(got === want, `${text.slice(0, 30)} ply ${ply}: got "${got}", wanted "${want}"`);
  }
  if (mate) check(mateName(g.moves[g.moves.length - 1].fen)?.id === mate, `${text.slice(0, 30)}: mate should be ${mate}`);
}
console.log(`${OPENINGS.length} games named`);
console.log(failed ? `${failed} failed` : '✓ names');
process.exit(failed ? 1 : 0);
