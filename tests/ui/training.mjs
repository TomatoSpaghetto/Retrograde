import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { openTab } from './tabs.mjs';

const args = process.argv.slice(2);
const user = args[0] || 'TomatoSpaghetto';
const gameId = args[1] || '191112679212';
const only = args.slice(2);
fs.mkdirSync('out', { recursive: true });
const PORT = 8774;
const server = spawn(process.execPath, ['serve.mjs', '--local', '--port', String(PORT)], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(400);
const UA = 'Retrograde chess app tests';
const cache = new Map();
async function nodeFetch(url) {
  if (!cache.has(url)) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    cache.set(url, { status: r.status, body: await r.text() });
  }
  return cache.get(url);
}

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const results = {};
const current = {};
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';

async function newPage(name, { intercept = false } = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  current[name] = { page, problems: null };
  await page.setViewport({ width: 1440, height: 1000 });
  const problems = [];
  current[name].problems = problems;
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(`[console.${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`[http ${r.status()}] ${r.url()}`); });
  const net = { on: intercept };
  if (intercept) await page.setRequestInterception(true);
  page.on('request', async (req) => {
    if (!net.on) return;
    if (!req.url().startsWith('https://api.chess.com/')) return req.continue();
    try {
      const r = await nodeFetch(req.url());
      req.respond({ status: r.status, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: r.body });
    } catch { req.abort(); }
  });
  const log = (...a) => console.log(`[${name} ${secs()}]`, ...a);
  const waitFor = async (fn, ms, what) => {
    const t = Date.now();
    while (Date.now() - t < ms) { if (await fn()) return; await sleep(120); }
    throw new Error('timeout: ' + what);
  };
  const open = async (hash) => {
    await page.goto(`http://localhost:${PORT}/${hash}`, { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
  };
  const move = (u) => page.evaluate((u) => {
    const b = window.__retro.board;
    if (!b.movable) return false;
    b.movable.onMove(u);
    return true;
  }, u);
  const text = (sel) => page.$eval(sel, (e) => e.textContent.trim()).catch(() => '');
  const stopIntercepting = async () => { net.on = false; await page.setRequestInterception(false); };
  return { page, problems, log, waitFor, open, move, text, stopIntercepting };
}

async function review() {
  const P = await newPage('review', { intercept: true });
  const { page, log, waitFor, open, move, text } = P;
  await open('#setup');
  await page.click('[data-sub="moves"]');
  await page.type('#importBox', `https://www.chess.com/game/live/${gameId}?username=${user.toLowerCase()}`);
  await page.click('#importGo');
  await waitFor(() => page.evaluate(() => !!window.__retro.S.loaded?.meta), 40000, 'import');
  await P.stopIntercepting();
  await openTab(page, 'review');
  await page.click('[data-depth="quick"]');
  const tr = Date.now();
  await page.click('#reviewRun');
  let lastDone = -1, still = 0;
  await waitFor(async () => {
    const st = await page.evaluate(() => { const R = window.__retro.review.state; return { done: R.run?.done, total: R.run?.total, ok: !!R.result, status: R.run?.status }; });
    if (st.ok) return true;
    if (st.done === lastDone) still++; else { still = 0; lastDone = st.done; }
    if (still && still % 100 === 0) log(`review stuck? ${st.done}/${st.total} (${st.status})`);
    return false;
  }, 300000, 'review');
  const sum = await page.evaluate(() => {
    const r = window.__retro.review.state.result;
    const k = (c) => ({ acc: r.sides[c].accuracy?.toFixed(1), b: r.sides[c].blunders, m: r.sides[c].mistakes, i: r.sides[c].inaccuracies, acpl: r.sides[c].acpl, great: r.sides[c].great });
    return { plies: r.per.length, me: r.me, w: k('w'), b: k('b'), clocks: r.clocks, book: r.bookPly, moments: r.moments.length,
      kinds: r.per.reduce((a, p) => { a[p.kind || 'plain'] = (a[p.kind || 'plain'] || 0) + 1; return a; }, {}),
      site: r.game.meta?.accuracy, phases: r.phaseStart };
  });
  log(`reviewed in ${((Date.now() - tr) / 1000).toFixed(1)}s:`, JSON.stringify(sum));
  if (!sum.me) throw new Error('the player\'s side was not recognised');
  await sleep(350);
  await page.screenshot({ path: 'out/t1-review.png' });
  await (await page.$('[data-pane="review"]')).screenshot({ path: 'out/t1-review-panel.png' });
  const orient = await page.evaluate(() => window.__retro.board.orientation);
  if (orient !== (sum.me === 'b' ? 'black' : 'white')) throw new Error('the board is not from the player\'s side: ' + orient);
  await page.keyboard.press('Home');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  const ply = await page.evaluate(() => window.__retro.review.state.ply);
  if (ply !== 3) throw new Error('arrow keys: ply ' + ply);
  const slip = await page.evaluate(() => {
    const r = window.__retro.review.state.result;
    const p = r.per.find((x) => x.mover === r.me && (x.tag === 'mistake' || x.tag === 'blunder')) || r.per.find((x) => x.tag);
    return p ? { ply: p.ply, best: p.best, san: p.san, bestSan: p.bestSan } : null;
  });
  if (slip) {
    await page.click(`#rvMoves [data-ply="${slip.ply}"]`);
    await page.click('[data-rv="retry"]');
    await waitFor(() => page.evaluate(() => !!window.__retro.board.movable), 5000, 'retry board');
    await move(slip.best);
    await waitFor(async () => (await text('.rv-now.retry .msg')).length > 0, 20000, 'retry verdict');
    log(`find a better move than ${slip.san}: played ${slip.bestSan} →`, await text('.rv-now.retry .msg'));
    await sleep(350);
    await page.screenshot({ path: 'out/t2-retry.png' });
    await page.click('[data-rv="back"]');
  }
  await page.click('#rvView [data-view="report"]');
  const add = await page.$('[data-rv="practice"]:not([disabled])');
  if (add) {
    await add.click();
    await waitFor(() => page.evaluate(() => window.__retro.S.tab === 'puzzles'), 5000, 'to puzzles');
    await page.click('[data-pz="next"]').catch(() => {});
    await waitFor(() => page.evaluate(() => window.__retro.trainer.state.cur?.kind === 'mistake'), 5000, 'card');
    const card = await page.evaluate(() => window.__retro.trainer.state.cur.p);
    await move(card.best);
    await waitFor(() => page.evaluate(() => window.__retro.trainer.state.cur?.done), 20000, 'card answered');
    log(`mistake card ${card.move}: ${await text('#pzSay')}`);
    await sleep(350);
    await page.screenshot({ path: 'out/t3-mistake.png' });
  } else log('no mistakes to keep');
  return P;
}

async function solveCurrent(P, { wrongFirst = false } = {}) {
  const { page, waitFor, move } = P;
  await waitFor(() => page.evaluate(() => window.__retro.trainer.state.cur?.stage === 'user'), 40000, 'puzzle ready');
  if (wrongFirst) {
    const u = await page.evaluate(() => {
      const c = window.__retro.trainer.state.cur;
      const inf = window.__retro.info(c.fen);
      const exp = c.p.moves[c.k];
      const m = inf.legal.find((x) => x.u !== exp && !x.s.includes('#'));
      return m?.u;
    });
    const tw = Date.now();
    await move(u);
    await waitFor(async () => /isn't it|works too/.test(await P.text('#pzSay')), 30000, `wrong move verdict for ${u} (says: ${await P.text('#pzSay')})`);
    P.log(`wrong-move check took ${((Date.now() - tw) / 1000).toFixed(1)}s`);
    P.log('wrong move:', await P.text('#pzSay'));
    await waitFor(() => page.evaluate(() => window.__retro.trainer.state.cur?.stage === 'user'), 5000, 'retry after the wrong move');
  }
  for (let guard = 0; guard < 20; guard++) {
    const st = await page.evaluate(() => { const c = window.__retro.trainer.state.cur; return { done: c.done, stage: c.stage, u: c.p.moves[c.k] }; });
    if (st.done) return;
    if (st.stage === 'user') await move(st.u);
    await sleep(200);
    await waitFor(() => page.evaluate(() => { const c = window.__retro.trainer.state.cur; return c.done || c.stage === 'user'; }), 10000, 'opponent reply');
  }
  throw new Error('puzzle never finished');
}

async function puzzles() {
  const P = await newPage('puzzles');
  const { page, log, waitFor, open, text } = P;
  await open('#puzzles');
  const tp = Date.now();
  await solveCurrent(P);
  const r1 = await page.evaluate(() => ({ say: document.querySelector('#pzSay').textContent, hist: window.__retro.trainer.state && JSON.parse(localStorage.getItem('retrograde.puzzles.v1')).history.length, p: window.__retro.trainer.state.cur.p }));
  log(`rated puzzle ${r1.p.id} (${r1.p.rating}, ${r1.p.themes.join(' ')}) in ${((Date.now() - tp) / 1000).toFixed(1)}s:`, r1.say, '| history', r1.hist);
  await sleep(350);
  await page.screenshot({ path: 'out/t4-puzzle.png' });
  await page.click('[data-pz="next"]');
  await solveCurrent(P, { wrongFirst: true });
  log('second puzzle:', await text('#pzSay'));
  await page.click('[data-mode="theme"]');
  await page.click('[data-theme="fork"]');
  await waitFor(() => page.evaluate(() => window.__retro.trainer.state.cur?.stage === 'user'), 40000, 'themed puzzle');
  const th = await page.evaluate(() => window.__retro.trainer.state.cur.p);
  if (!th.themes.includes('fork')) throw new Error('theme puzzle without the theme: ' + th.themes);
  await solveCurrent(P);
  log(`fork puzzle ${th.id} (${th.rating}):`, await text('#pzSay'));
  await page.screenshot({ path: 'out/t5-theme.png' });
  await page.click('[data-mode="rush"]');
  await page.evaluate(() => { window.__retro.trainer.state.rushMinutes = 0.4; });
  await page.click('[data-pz="rush"]');
  for (let i = 0; i < 2; i++) {
    await solveCurrent(P);
    await waitFor(() => page.evaluate(() => { const c = window.__retro.trainer.state.cur; return !c?.done || !window.__retro.trainer.state.rush?.running; }), 15000, 'next rush puzzle');
  }
  await page.screenshot({ path: 'out/t6-rush.png' });
  await waitFor(async () => /Time's up/.test(await text('#pzSay')), 40000, 'rush over');
  log('rush:', await text('#pzSay'));
  return P;
}

async function lessons() {
  const P = await newPage('lessons');
  const { page, log, waitFor, open, move, text } = P;
  await open('#lessons');
  const st = () => page.evaluate(() => { const c = window.__retro.lessons.state.cur; return c ? { state: c.state, msg: c.msg, arrows: c.arrows, moves: c.moves } : null; });
  await page.click('[data-lesson="square"]');
  await waitFor(async () => (await st())?.state === 'user', 20000, 'lesson ready');
  await move('g2g3');
  await waitFor(async () => (await st())?.state === 'slipped', 20000, 'slip');
  log('slip:', (await st()).msg.replace(/<[^>]+>/g, ''));
  await sleep(350);
  await page.screenshot({ path: 'out/t7-slip.png' });
  await page.click('[data-ls="back"]');
  await waitFor(async () => (await st())?.state === 'user', 5000, 'taken back');
  const playOut = async (limit) => {
    for (let i = 0; i < limit; i++) {
      const s = await st();
      if (s.state === 'done') return true;
      await page.click('[data-ls="hint"]');
      await waitFor(async () => (await st()).arrows?.length > 0, 15000, 'hint');
      const a = (await st()).arrows[0];
      const promo = await page.evaluate((from, to) => {
        const inf = window.__retro.info(window.__retro.lessons.state.cur.fen);
        return inf.legal.find((m) => m.f === from && m.t === to)?.u;
      }, a.from, a.to);
      await move(promo);
      await waitFor(async () => ['user', 'done', 'slipped'].includes((await st()).state), 20000, 'reply');
      if ((await st()).state === 'slipped') throw new Error('the hint slipped: ' + (await st()).msg);
    }
    return (await st()).state === 'done';
  };
  const won = await playOut(12);
  log('outrun the king:', won ? 'done' : 'not done', '|', (await st()).msg.replace(/<[^>]+>/g, ''));
  await page.screenshot({ path: 'out/t8-lesson.png' });
  await page.click('[data-ls="list"]');
  await page.click('[data-lesson="kpk-hold"]');
  await waitFor(async () => (await st())?.state === 'user', 20000, 'draw lesson ready');
  await playOut(2);
  log('hold the draw:', (await st()).msg.replace(/<[^>]+>/g, ''));
  await page.click('[data-ls="list"]');
  await page.click('[data-lesson="p-fork"]');
  await page.click('[data-ls="drill"]');
  await waitFor(() => page.evaluate(() => window.__retro.S.tab === 'puzzles' && window.__retro.trainer.state.cur?.stage === 'user'), 40000, 'drill puzzle');
  await solveCurrent(P);
  log('drill:', await text('#pzIntro .banner'), '|', await text('#pzSay'));
  await openTab(page, 'lessons');
  await page.screenshot({ path: 'out/t9-lessons.png' });
  return P;
}

async function progress() {
  const P = await newPage('progress', { intercept: true });
  const { page, log, waitFor, open, text } = P;
  await open('#progress');
  await page.type('#progUser', user);
  await page.select('#progMonths', '3');
  await page.click('#progGo');
  await waitFor(async () => /games\./.test(await text('#progNote')) || /No standard/.test(await text('#progNote')), 60000, 'games');
  const s = await page.evaluate(() => ({
    note: document.querySelector('#progNote').textContent, charts: document.querySelectorAll('#progOut .pg-chart').length,
    rows: [...document.querySelectorAll('#progOut .pg-table tbody tr')].slice(0, 6).map((r) => r.textContent.replace(/\s+/g, ' ').trim()),
  }));
  log(JSON.stringify(s));
  for (let k = 0; k < 10; k++) {
    const chart = await page.$('#pgRating');
    if (!chart) break;
    const b = await chart.boundingBox().catch(() => null);
    if (!b) { await sleep(200); continue; }
    await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.5);
    log('tooltip:', await text('#pgRating .tip').catch(() => ''));
    break;
  }
  await page.screenshot({ path: 'out/t10-progress.png', fullPage: false });
  const el = await page.$('#progOut');
  await el.screenshot({ path: 'out/t10-progress-panel.png' });
  return P;
}

const steps = { review, puzzles, lessons, progress };
const pagesByStep = {};
const run = only.length ? only : Object.keys(steps);
let failed = 0;
await Promise.all(run.map(async (name) => {
  let P = null;
  try {
    P = await steps[name]();
    const probs = P.problems.filter((x) => !/favicon/.test(x));
    console.log(`${probs.length ? '✗' : '✓'} ${name}${probs.length ? ':\n  ' + probs.join('\n  ') : ''}`);
    if (probs.length) failed++;
  } catch (err) {
    failed++;
    const c = current[name];
    console.log(`✗ ${name}: ${err.message}${c?.problems?.length ? '\n  ' + c.problems.join('\n  ') : ''}`);
    if (c?.page) await c.page.screenshot({ path: `out/fail-training-${name}.png` }).catch(() => {});
  }
}));
console.log(`done in ${secs()}`);
await browser.close();
server.kill();
process.exit(failed ? 1 : 0);
