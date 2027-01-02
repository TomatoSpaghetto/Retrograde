import puppeteer from 'puppeteer-core';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { openTab } from './tabs.mjs';

const label = process.argv[2] || 'now';
const only = process.argv.slice(3);
const OUT = path.resolve('out/look', label);
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
if (!fs.existsSync('out/many-fixture.zip')) execFileSync(process.execPath, ['many.mjs', 'empty'], { stdio: 'ignore' });
const ZIP = path.resolve('out/many-fixture.zip');
const GAME = '1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8#';
const SIZES = {
  desktop: { width: 1440, height: 900 },
  laptop: { width: 1280, height: 720 },
  tablet: { width: 820, height: 1180 },
  phone: { width: 390, height: 844 },
  small: { width: 360, height: 640 },
};
const sizes = (process.env.SIZES || 'desktop,laptop,phone').split(',');

const server = spawn(process.execPath, ['serve.mjs', '--local', '--port', '8783'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(400);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
const page = await browser.newPage();
await page.setViewport(SIZES.desktop);
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
const shots = [];
async function waitFor(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return; await sleep(100); }
  throw new Error('timeout: ' + what);
}
async function shoot(name, { scheme = 'light', full = true, after, on = sizes } = {}) {
  if (only.length && !only.includes(name)) return;
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  for (const s of on) {
    await page.setViewport(SIZES[s]);
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(350);
    if (after) await after(s);
    const file = path.join(OUT, `${name}-${s}${scheme === 'dark' ? '-dark' : ''}.png`);
    await page.screenshot({ path: file });
    shots.push(file);
    if (full && (s === 'phone' || s === 'small')) {
      const tall = path.join(OUT, `${name}-${s}${scheme === 'dark' ? '-dark' : ''}-full.png`);
      await page.screenshot({ path: tall, fullPage: true });
      const h = await page.evaluate(() => document.documentElement.scrollHeight);
      shots.push(`${tall} (${h}px tall)`);
    }
  }
  await page.setViewport(SIZES.desktop);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
}

try {
  await page.goto('http://localhost:8783/#setup', { waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await page.evaluate(() => new Promise((resolve) => { localStorage.clear(); const q = indexedDB.deleteDatabase('retrograde-games'); q.onsuccess = q.onerror = q.onblocked = () => resolve(); }));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await shoot('setup');

  await page.click('#setupSeg [data-sub="moves"]');
  await page.$eval('#movesText', (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, GAME);
  await page.click('#loadMoves');
  await waitFor(() => page.evaluate(() => !document.getElementById('movesPick').hidden), 5000, 'the moves to load');
  await shoot('setup-moves');

  await openTab(page, 'review');
  await page.evaluate(() => document.querySelector('#reviewDepth [data-depth="quick"]')?.click());
  await shoot('review-start', { full: false });
  await page.click('#reviewRun');
  await waitFor(() => page.evaluate(() => !!window.__retro.review.state.result), 120000, 'the review');
  await sleep(300);
  await shoot('review-report');
  await shoot('review-report', { scheme: 'dark', full: false });
  await page.evaluate(() => document.querySelector('#rvView [data-view="moves"]').click());
  await sleep(300);
  await page.evaluate(() => document.querySelector('#rvMoves [data-ply="19"]')?.click());
  await sleep(300);
  await shoot('review-moves');
  await shoot('review-moves', { scheme: 'dark', full: false });

  await page.click('#libFile').catch(() => {});
  await openTab(page, 'games');
  const lib = await page.$('#libFile');
  await lib.uploadFile(ZIP);
  await waitFor(async () => (await page.$$('.lib-row')).length > 0, 15000, 'the games list');
  await page.evaluate(() => document.querySelector('.lib-main')?.click());
  await sleep(300);
  await shoot('games');
  await shoot('games-sheet', { full: false, on: ['phone'], after: async () => { await page.evaluate(() => document.querySelectorAll('.lib-main')[2]?.click()); await sleep(400); } });
  await page.evaluate(() => document.getElementById('stageClose').click());
  await shoot('menu', { full: false, on: ['phone', 'desktop'], after: async () => { await page.click('#menu-games'); await sleep(250); } });
  await page.keyboard.press('Escape');

  await openTab(page, 'many');
  await waitFor(() => page.evaluate(() => /takes|reviewed/.test(document.getElementById('manyEstimate').textContent)), 60000, 'the estimate');
  await shoot('many-start', { full: false });
  await page.evaluate(() => document.getElementById('manyGo').click());
  await waitFor(() => page.evaluate(() => /^Done/.test(document.getElementById('manyRun').textContent)), 180000, 'the many-games run');
  await shoot('many');

  await openTab(page, 'progress');
  await page.$eval('#progUser', (e) => { e.value = 'Fixture-Player'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.select('#progMonths', 'all');
  await page.click('#progGo');
  await waitFor(() => page.evaluate(() => document.getElementById('progOut').children.length > 0), 30000, 'progress');
  await sleep(500);
  await shoot('progress');

  await openTab(page, 'lessons');
  await sleep(500);
  await shoot('lessons');

  await openTab(page, 'puzzles');
  await page.evaluate(() => document.querySelector('#pzMode [data-mode="mistakes"]')?.click());
  await sleep(800);
  await page.evaluate(() => { const b = [...document.querySelectorAll('#pzIntro button')].find((x) => /start|begin|go/i.test(x.textContent)); b?.click(); });
  await sleep(800);
  await shoot('puzzles');

  await openTab(page, 'setup');
  await page.click('#setupSeg [data-sub="edit"]');
  await page.click('#startPos');
  await sleep(200);
  await shoot('setup-edit');
  await page.evaluate(() => document.querySelector('[data-goto="play"]').click());
  await sleep(500);
  await page.evaluate(() => { for (const id of ['coachOn', 'linesOn']) { const b = document.getElementById(id); if (b && !b.checked) b.click(); } });
  const move = async (a, b) => { await page.click(`.sq[data-sq="${a}"]`); await page.click(`.sq[data-sq="${b}"]`); };
  await move('e2', 'e4');
  await waitFor(() => page.evaluate(() => (window.__retro.S.play?.moves?.length || window.__retro.playGame?.()?.moves?.length || 0) >= 2), 20000, 'the engine reply').catch(() => {});
  await sleep(1500);
  await shoot('play');
  await page.click('#newGame');
  await shoot('play-undo', { full: false, on: ['phone'] });

  await openTab(page, 'trace');
  await sleep(300);
  await shoot('trace');
  await openTab(page, 'path');
  await sleep(300);
  await shoot('path');

  await page.evaluate(() => document.getElementById('engineBtn').click());
  await sleep(300);
  await shoot('settings', { full: false });
  await page.keyboard.press('Escape');
} catch (e) {
  console.log('FAILED:', e.message);
  await page.screenshot({ path: path.join(OUT, 'failed.png') });
} finally {
  console.log(shots.map((s) => path.relative(process.cwd(), s)).join('\n'));
  console.log(problems.length ? 'PROBLEMS:\n' + [...new Set(problems)].join('\n') : 'No console errors.');
  await browser.close();
  server.kill();
}
