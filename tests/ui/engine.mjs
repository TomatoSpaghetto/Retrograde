import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { openTab } from './tabs.mjs';

const only = process.argv.slice(2);
fs.mkdirSync('out', { recursive: true });
const servers = [
  spawn(process.execPath, ['serve.mjs', '--local', '--port', '8771'], { stdio: 'ignore' }),
  spawn(process.execPath, ['serve.mjs', '--local', '--isolate', '--port', '8772'], { stdio: 'ignore' }),
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(600);

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--window-size=1440,960'],
});
const problems = [];
const T0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
async function newPage() {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(`[console.${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  return page;
}
async function waitFor(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return true; await sleep(150); }
  throw new Error('timeout waiting for ' + what);
}
const infoText = (page) => page.$eval('#engineInfo', (e) => e.textContent);
const depthOf = (t) => +(/depth (\d+)/.exec(t)?.[1] ?? 0);
async function openPlay(page, base, fen) {
  await page.goto(base + '#setup', { waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await page.click('[data-sub="edit"]');
  if (fen) {
    await page.$eval('#fenInput', (el, f) => { el.value = f; el.dispatchEvent(new Event('change')); }, fen);
  } else await page.click('#startPos');
  await page.click('[data-goto="play"]');
  await page.click('[data-opp="none"]');
}
const setting = (page, patch) => page.evaluate((p) => window.__retro.updateEngineSettings(p), patch);
const reset = (page) => page.evaluate(() => { localStorage.removeItem('retrograde.engine.v1'); localStorage.removeItem('retrograde.session'); });

const scenarios = {
  async full() {
    const page = await newPage();
    await page.goto('http://localhost:8771/#play', { waitUntil: 'load' });
    await reset(page);
    await openPlay(page, 'http://localhost:8771/');
    await page.click('#engineBtn');
    await page.waitForSelector('#engineDialog[open]');
    await sleep(300);
    const d = await page.evaluate(() => ({
      fullDisabled: document.querySelector('#netSeg [data-net="full"]').disabled,
      threadsDisabled: document.getElementById('threads').disabled,
      isolateShown: !document.getElementById('isolateRow').hidden,
      note: document.getElementById('threadsNote').textContent,
    }));
    log('dialog (not isolated):', JSON.stringify(d));
    if (d.fullDisabled || !d.threadsDisabled || !d.isolateShown) throw new Error('unexpected dialog state');
    await page.screenshot({ path: 'out/e1-dialog.png' });
    const t = Date.now();
    await page.click('#netSeg [data-net="full"]');
    await page.click('#engineClose');
    await waitFor(async () => (await infoText(page)).includes('Full NNUE') && depthOf(await infoText(page)) >= 12, 120000, 'full network analysis');
    log(`full network analysing after ${((Date.now() - t) / 1000).toFixed(1)}s:`, await infoText(page), '| chip:', await page.$eval('#engineChip', (e) => e.textContent));
    await page.screenshot({ path: 'out/e2-full.png' });
    await setting(page, { depth: 0 });
    await waitFor(async () => (await infoText(page)).includes('no limit') && depthOf(await infoText(page)) >= 22, 120000, 'unlimited depth');
    const a = depthOf(await infoText(page));
    await sleep(6000);
    const b = depthOf(await infoText(page));
    log(`unlimited analysis: depth ${a} → ${b} in 6 s |`, await infoText(page));
    if (b < a) throw new Error('depth went down');
    await setting(page, { depth: 24, net: 'lite' });
    await page.close();
  },

  async levels() {
    const page = await newPage();
    await page.goto('http://localhost:8771/#play', { waitUntil: 'load' });
    await reset(page);
    await openPlay(page, 'http://localhost:8771/');
    await page.click('[data-opp="engine"]');
    await page.click('[data-color="b"]');
    await page.$eval('#level', (el) => { el.value = '12'; el.dispatchEvent(new Event('input')); });
    await page.select('#thinkTime', '3000');
    await page.click('#newGame');
    const t = Date.now();
    await waitFor(() => page.evaluate(() => window.__retro.S.game.ply >= 1), 20000, 'engine move');
    const ms = Date.now() - t;
    log(`full strength, 3 s: first move after ${(ms / 1000).toFixed(1)}s |`, await page.$eval('#levelOut', (e) => e.textContent), '|', await page.$eval('#levelNote', (e) => e.textContent));
    if (ms < 2500) throw new Error('moved too fast for a 3 s thinking time');
    await page.$eval('#level', (el) => { el.value = '0'; el.dispatchEvent(new Event('input')); });
    const disabled = await page.$eval('#thinkTime', (e) => e.disabled);
    log('beginner level disables the thinking time:', disabled);
    if (!disabled) throw new Error('thinking time should be off for beginner levels');
    await page.close();
  },

  async cloud() {
    const page = await newPage();
    await page.goto('http://localhost:8771/#play', { waitUntil: 'load' });
    await reset(page);
    await openPlay(page, 'http://localhost:8771/', 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3');
    await page.click('#linesOn');
    await waitFor(() => page.evaluate(() => !document.getElementById('cloudBox').hidden), 20000, 'cloud analysis');
    log('cloud:', (await page.$eval('#cloudBox', (e) => e.innerText)).replace(/\s+/g, ' ').slice(0, 160));
    await page.screenshot({ path: 'out/e3-cloud.png' });
    await openPlay(page, 'http://localhost:8771/', '8/8/8/4k3/8/8/4P3/4K3 w - - 0 1');
    await waitFor(() => page.evaluate(() => /tablebase/i.test(document.getElementById('cloudBox').textContent)), 20000, 'tablebase');
    log('tablebase:', (await page.$eval('#cloudBox', (e) => e.innerText)).replace(/\s+/g, ' '));
    await openPlay(page, 'http://localhost:8771/', '8/8/8/8/8/2k5/8/4K2Q w - - 0 1');
    await waitFor(() => page.evaluate(() => /wins/i.test(document.getElementById('cloudBox').textContent)), 20000, 'tablebase win');
    log('tablebase win:', (await page.$eval('#cloudBox', (e) => e.innerText)).replace(/\s+/g, ' '), '| bar:', await page.$eval('#evalbar', (e) => e.textContent.trim()));
    await page.screenshot({ path: 'out/e4-tablebase.png' });
    await page.close();
  },

  async threads() {
    const page = await newPage();
    await page.goto('http://localhost:8772/#play', { waitUntil: 'load' });
    await reset(page);
    await openPlay(page, 'http://localhost:8772/');
    const iso = await page.evaluate(() => crossOriginIsolated);
    if (!iso) throw new Error('page is not cross-origin isolated');
    for (const net of ['lite', 'full']) {
      await setting(page, { net, threads: 2, depth: 0 });
      const label = net === 'full' ? 'Full NNUE · 2 threads' : 'Lite · 2 threads';
      await waitFor(async () => (await infoText(page)).includes(label) && depthOf(await infoText(page)) >= 14, 150000, `${net} with 2 threads`);
      await sleep(2000);
      log(`${net}, 2 threads:`, await infoText(page));
    }
    await page.click('#engineBtn');
    await page.waitForSelector('#engineDialog[open]');
    await sleep(300);
    log('dialog (isolated):', await page.evaluate(() => ({ threadsDisabled: document.getElementById('threads').disabled, max: document.getElementById('threads').max, isolateShown: !document.getElementById('isolateRow').hidden })));
    await page.screenshot({ path: 'out/e5-threads.png' });
    await setting(page, { net: 'lite', threads: 1, depth: 24 });
    await page.close();
  },

  async shared() {
    const gets = [];
    const watch = (page) => page.on('request', (r) => { if (r.method() === 'GET' && /stockfish-19(-single)?\.wasm$/.test(r.url())) gets.push(r.url().split('/').pop()); });
    const reviewOnce = async (page) => {
      await page.goto('http://localhost:8772/#setup', { waitUntil: 'load' });
      await page.waitForSelector('.sq[data-sq="e4"]');
      await setting(page, { net: 'full', threads: 2, searchNet: 'full', searchEngines: 3 });
      await page.click('[data-sub="moves"]');
      await page.$eval('#movesText', (e) => { e.value = ''; });
      await page.type('#movesText', '1.e4c52.Nf3e63.Nc3a64.d4cxd45.Nxd4Qc7');
      await page.click('#loadMoves');
      await waitFor(() => page.evaluate(() => window.__retro.S.loaded?.moves.length === 10), 5000, 'the glued moves to load');
      await openTab(page, 'review');
      await page.click('#reviewSrc [data-src="loaded"]');
      await page.click('[data-depth="quick"]');
      await page.click('#reviewRun');
      await waitFor(() => page.evaluate(() => window.__retro.review.state.run?.status === 'done'), 240000, 'the review');
      return page.evaluate(() => window.__retro.review.state.run.engines.map((e) => e.build?.file));
    };
    const page = await newPage();
    await page.goto('http://localhost:8772/#setup', { waitUntil: 'load' });
    await reset(page);
    await page.evaluate(() => caches.delete('retrograde-stockfish-net'));
    watch(page);
    const files = await reviewOnce(page);
    log('review engines', files.join(', '), '· network downloads', gets.length, gets.join(', '));
    if (gets.length !== 1) throw new Error(`the full network was downloaded ${gets.length} times, not once`);
    if (!files.every((f) => f === 'stockfish-19.js')) throw new Error('the review engines did not share the multi-threaded build: ' + files.join(', '));
    await page.close();
    const again = await newPage();
    watch(again);
    await reviewOnce(again);
    log('second visit: network downloads', gets.length - 1);
    if (gets.length !== 1) throw new Error('the second visit downloaded the network again instead of using the stored copy');
    await again.close();
  },
  async worker() {
    const page = await newPage();
    await page.goto('http://localhost:8771/#play', { waitUntil: 'load' });
    await reset(page);
    await page.reload({ waitUntil: 'load' });
    await page.click('#engineBtn');
    await page.waitForSelector('#engineDialog[open]');
    await page.click('#isolate');
    await waitFor(() => page.evaluate(() => crossOriginIsolated).catch(() => false), 30000, 'isolation by the service worker');
    log('isolated by the service worker:', await page.evaluate(() => ({ iso: crossOriginIsolated, sw: !!navigator.serviceWorker.controller })));
    await page.waitForSelector('#engineBtn');
    await page.click('#engineBtn');
    await page.waitForSelector('#engineDialog[open]');
    await sleep(300);
    const d = await page.evaluate(() => ({ threadsDisabled: document.getElementById('threads').disabled, isolateShown: !document.getElementById('isolateRow').hidden }));
    log('dialog once isolated:', JSON.stringify(d));
    if (d.threadsDisabled) throw new Error('threads still off');
    await page.click('#engineClose');
    await openPlay(page, 'http://localhost:8771/');
    await setting(page, { threads: 2 });
    await waitFor(async () => (await infoText(page)).includes('2 threads') && depthOf(await infoText(page)) >= 12, 60000, 'threads through the service worker');
    log('through the service worker:', await infoText(page));
    const explorer = await page.evaluate(async () => (await fetch('https://explorer.lichess.org/masters?fen=rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR%20b%20KQkq%20-%200%201&moves=0&topGames=1')).ok).catch((e) => 'failed: ' + e.message);
    log('explorer while isolated:', explorer);
    await setting(page, { isolate: false });
    await page.reload({ waitUntil: 'load' });
    await waitFor(() => page.evaluate(() => !crossOriginIsolated && !navigator.serviceWorker.controller).catch(() => false), 30000, 'isolation off');
    log('isolation off again:', await page.evaluate(() => ({ iso: crossOriginIsolated, sw: !!navigator.serviceWorker.controller })));
    await page.close();
  },
};

let failed = 0;
try {
  for (const [name, fn] of Object.entries(scenarios)) {
    if (only.length && !only.includes(name)) continue;
    try { log('▶', name); await fn(); log('✓', name); } catch (e) { failed++; log('✗', name, e.message); }
  }
} finally {
  console.log(problems.length ? 'PROBLEMS:\n' + [...new Set(problems)].join('\n') : 'No console errors.');
  await browser.close();
  for (const s of servers) s.kill();
}
process.exit(failed || problems.length ? 1 : 0);
