import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
page.on('console', (m) => console.log('>', m.text()));
await page.goto('http://localhost:8765/#setup', { waitUntil: 'load' });
await page.waitForSelector('.sq[data-sq="e4"]');
const res = await page.evaluate(async (nodes, nodeLimit) => {
  const { GuidedSearch } = await import('/js/guide.js');
  const { W } = window.__retro;
  const g = JSON.parse(W.parse_game('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O Nbd7 11. g4 b5 12. g5 b4'));
  const target = g.final_fen, start = g.start_fen;
  const gs = new GuidedSearch();
  const after = (f, u) => JSON.parse(W.apply_uci(f, u)).fen;
  // instrument
  const t = { rank: 0, children: 0, feas: 0, nFeas: 0, nRank: 0 };
  const rank0 = gs.rank.bind(gs);
  gs.rank = async (...a) => { const s = performance.now(); const r = await rank0(...a); t.rank += performance.now() - s; t.nRank++; return r; };
  const out = [];
  const T = performance.now();
  const g0 = gs.game.bind(gs); gs.game = async (o) => { const r = await g0(o); if (r) out.push(['engine', r.engineMoves, 'of', r.line.length]); return r; };
  await gs.run({ start, target, opts: {}, base: 24, count: 6, nodes, nodeLimit, after,
    onGame: (l) => out.push([l.length, ((performance.now() - T) / 1000).toFixed(1)]) });
  return { total: ((performance.now() - T) / 1000).toFixed(1), games: out, rankMs: Math.round(t.rank), nRank: t.nRank };
}, +(process.argv[2] || 30000), +(process.argv[3] || 40000));
console.log(JSON.stringify(res));
await browser.close();
