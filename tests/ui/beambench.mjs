import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://localhost:8765/#setup', { waitUntil: 'load' });
await page.waitForSelector('.sq[data-sq="e4"]');
const res = await page.evaluate(async (cfg) => {
  const { GuidedSearch } = await import('/js/guide.js');
  const { W } = window.__retro;
  const g = JSON.parse(W.parse_game('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O Nbd7 11. g4 b5 12. g5 b4'));
  const gs = new GuidedSearch(cfg.engines);
  const after = (f, u) => JSON.parse(W.apply_uci(f, u)).fen;
  const t = { rank: 0, nRank: 0, ch: 0, nCh: 0, fe: 0, nFe: 0 };
  const r0 = gs.rank.bind(gs);
  gs.rank = async (...a) => { const s = performance.now(); const r = await r0(...a); t.rank += performance.now() - s; t.nRank++; return r; };
  const out = [];
  const T = performance.now();
  const origRun = gs.run.bind(gs);
  await origRun({ start: g.start_fen, target: g.final_fen, opts: {}, base: 24, count: 2, nodes: cfg.nodes, width: cfg.width, after,
    onGame: (l) => out.push([l.length, ((performance.now() - T) / 1000).toFixed(1)]),
    onProgress: () => { if (gs.oracle && !gs.oracle.__w) { gs.oracle.__w = 1; const o = gs.oracle; const c0 = o.children.bind(o), f0 = o.feasible.bind(o);
      o.children = async (...a) => { const s = performance.now(); const r = await c0(...a); t.ch += performance.now() - s; t.nCh++; return r; };
      o.feasible = async (...a) => { const s = performance.now(); const r = await f0(...a); t.fe += performance.now() - s; t.nFe++; return r; }; } } });
  return { total: ((performance.now() - T) / 1000).toFixed(1), games: out, ...Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v)])) };
}, { nodes: +(process.argv[2] || 20000), width: +(process.argv[3] || 6), engines: +(process.argv[4] || 2) });
console.log(JSON.stringify(res));
await browser.close();
