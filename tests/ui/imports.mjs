import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const [user = 'TomatoSpaghetto', gameId = '191112679212'] = process.argv.slice(2);
fs.mkdirSync('out', { recursive: true });
const server = spawn(process.execPath, ['serve.mjs', '--local', '--port', '8773'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(500);
const UA = 'Retrograde chess app tests';
const cache = new Map();
async function chesscom(url) {
  if (!cache.has(url)) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    cache.set(url, { status: r.status, body: await r.text() });
  }
  return cache.get(url);
}
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const problems = [];
const expected = (t) => t.includes('nosuchplayer_zz9q');
page.on('console', (m) => { const t = `[console.${m.type()}] ${m.text()} ${m.location()?.url || ''}`; if (['error', 'warning'].includes(m.type()) && !expected(t)) problems.push(t); });
page.on('response', (r) => { if (r.status() >= 400 && !expected(r.url())) problems.push(`[http ${r.status()}] ${r.url()}`); });
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
let intercepting = true;
await page.setRequestInterception(true);
page.on('request', async (req) => {
  if (!intercepting) return;
  if (!req.url().startsWith('https://api.chess.com/')) return req.continue();
  try {
    const r = await chesscom(req.url());
    req.respond({ status: r.status, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: r.body });
  } catch (e) { req.abort(); }
});
const log = (...a) => console.log(...a);
const note = () => page.$eval('#importNote', (e) => e.textContent);
async function waitFor(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return; await sleep(150); }
  throw new Error('timeout: ' + what);
}
const loaded = () => page.evaluate(() => { const L = window.__retro.S.loaded; return L ? { n: L.moves.length, pick: L.pick, meta: L.meta } : null; });
const fresh = async () => {
  await page.goto('about:blank');
  await page.goto('http://localhost:8773/#setup', { waitUntil: 'load' });
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await page.click('[data-sub="moves"]');
};
const steps = {
  async withUsername() {
    await fresh();
    await page.type('#importBox', `https://www.chess.com/game/live/${gameId}?username=${user.toLowerCase()}`);
    await page.click('#importGo');
    await waitFor(async () => (await loaded())?.meta, 30000, 'game loaded');
    log('with ?username=:', JSON.stringify(await loaded()), '|', await note());
    await page.screenshot({ path: 'out/i1-chesscom.png' });
  },
  async askUsername() {
    await fresh();
    await page.type('#importBox', `https://www.chess.com/game/live/${gameId}`);
    await page.click('#importGo');
    await waitFor(async () => !(await page.$eval('#importUserRow', (e) => e.hidden)), 10000, 'username prompt');
    log('without ?username=:', await note());
    await page.type('#importUser', user);
    await page.click('#importUserGo');
    await waitFor(async () => (await loaded())?.meta, 30000, 'game loaded after the username');
    log('  then found:', (await loaded()).n, 'plies |', await note());
  },
  async userList() {
    await fresh();
    await page.type('#importBox', user);
    await page.keyboard.press('Enter');
    await waitFor(async () => !(await page.$eval('#importList', (e) => e.hidden)), 30000, 'list');
    const n = await page.$$eval('#importList [data-game]', (b) => b.length);
    log('username lists', n, 'games |', await note());
    await page.screenshot({ path: 'out/i2-list.png' });
    await page.click('#importList [data-game="0"]');
    await waitFor(async () => (await loaded())?.meta, 10000, 'picked game');
    log('  picked:', await note());
  },
  async pasteLink() {
    await fresh();
    await page.evaluate((link) => {
      const dt = new DataTransfer();
      dt.setData('text', link);
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    }, `https://www.chess.com/game/live/${gameId}?username=${user}`);
    await waitFor(async () => (await loaded())?.meta, 30000, 'pasted link');
    log('pasted link loads:', (await loaded()).n, 'plies');
  },
  async lichess() {
    await fresh();
    const tv = await (await fetch('https://lichess.org/api/tv/channels')).json();
    const id = tv.rapid?.gameId || tv.blitz?.gameId || tv.best.gameId;
    await page.type('#importBox', `https://lichess.org/${id}#4`);
    await page.click('#importGo');
    const settled = async () => !(await page.$eval('#importGo', (e) => e.disabled));
    await sleep(200);
    await waitFor(settled, 30000, 'lichess game');
    log('lichess game:', JSON.stringify(await loaded()), '|', await note());
    if ((await loaded())?.pick !== 4) throw new Error('the #4 in the link should pick ply 4');
    const studies = (await (await fetch('https://lichess.org/api/study/by/thibault')).text()).trim().split('\n').map((l) => JSON.parse(l));
    await page.$eval('#importBox', (e) => { e.value = ''; });
    await page.type('#importBox', `https://lichess.org/study/${studies[0].id}`);
    await page.click('#importGo');
    await sleep(200);
    await waitFor(settled, 30000, 'study');
    const chapters = await page.$$eval('#importList [data-game]', (b) => b.map((x) => x.textContent));
    log('study chapters:', chapters.length, chapters.slice(0, 3));
    await page.screenshot({ path: 'out/i3-study.png' });
  },
  async traceFromImport() {
    await fresh();
    await page.type('#importBox', `https://www.chess.com/game/live/${gameId}?username=${user}`);
    await page.click('#importGo');
    await waitFor(async () => (await loaded())?.meta, 30000, 'game loaded');
    await page.$eval('#movesSlider', (el) => { el.value = '20'; el.dispatchEvent(new Event('input')); });
    intercepting = false;
    await page.setRequestInterception(false);
    await page.click('[data-goto="trace"]');
    await page.$eval('#traceTime', (e) => { e.value = '40s'; e.dispatchEvent(new Event('input')); });
    await page.click('#traceRun');
    await waitFor(() => page.evaluate(() => ['done', 'stopped', 'error', 'impossible'].includes(window.__retro.S.results.trace?.status)), 120000, 'trace done');
    await waitFor(() => page.evaluate(() => (window.__retro.S.results.trace?.games || []).every((g) => g.grade || g.gradeErr)), 60000, 'grades');
    const r = await page.evaluate(() => {
      const run = window.__retro.S.results.trace;
      const games = run.games.filter((g) => g.grade).sort((a, b) => b.grade.score - a.grade.score);
      return { status: run.status, n: games.length, yours: games.find((g) => g.kinds.has('yours'))?.grade.score, best: games[0]?.grade.score, bestKinds: [...(games[0]?.kinds || [])], who: document.querySelector('#traceOut .g-who')?.textContent };
    });
    log('trace from the imported game:', JSON.stringify(r));
    await page.screenshot({ path: 'out/i4-trace.png' });
    await page.setRequestInterception(true);
    intercepting = true;
    if (r.yours == null) throw new Error('the imported game should be listed');
  },
  async errors() {
    await fresh();
    for (const t of ['https://www.chess.com/game/live/191112679212?username=nosuchplayer_zz9q', 'https://www.chess.com/game/live/100000000001?username=TomatoSpaghetto', 'https://example.com/x', 'https://lichess.org/@/thibault']) {
      await page.$eval('#importBox', (e) => { e.value = ''; });
      await page.type('#importBox', t);
      await page.click('#importGo');
      await waitFor(async () => (await page.$eval('#importNote', (e) => e.className)).includes('bad'), 30000, 'error for ' + t);
      log(`error for ${t}:`, await note());
    }
  },
};
const only = process.argv.slice(4);
let failed = 0;
try {
  for (const [name, fn] of Object.entries(steps)) {
    if (only.length && !only.includes(name)) continue;
    try { await fn(); log('✓', name); } catch (e) { failed++; log('✗', name, e.message, '| note:', await note().catch(() => '')); await page.screenshot({ path: `out/fail-import-${name}.png` }); }
  }
} finally {
  console.log(problems.length ? 'PROBLEMS:\n' + [...new Set(problems)].join('\n') : 'No console errors.');
  await browser.close();
  server.kill();
}
process.exit(failed || problems.length ? 1 : 0);
