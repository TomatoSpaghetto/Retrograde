import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { wasm, SITE } from '../search/node-env.mjs';
import { openTab } from './tabs.mjs';

const W = await wasm();
const { makeZip } = await import(path.join(SITE, 'js/zip.js'));
const USER = 'Fixture-Player';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
fs.mkdirSync('out', { recursive: true });
const ZIP = path.resolve('out/many-fixture.zip');

let seed = 77;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const hex = (n) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('');
const two = (n) => String(n).padStart(2, '0');
let serial = 0;

function game({ ucis = null, plies = 24, meWhite, opp, day }) {
  const n = serial++;
  let us = ucis;
  if (!us) {
    us = [];
    let fen = START;
    for (let k = 0; k < plies; k++) {
      const inf = JSON.parse(W.position_info(fen));
      if (!inf.legal.length) break;
      const m = inf.legal[Math.floor(rnd() * inf.legal.length)];
      us.push(m.u);
      fen = JSON.parse(W.apply_uci(fen, m.u)).fen;
      if (!JSON.parse(W.position_info(fen)).legal.length) break;
    }
  }
  const moves = JSON.parse(W.replay_line(START, JSON.stringify(us))).moves;
  const fen = moves[moves.length - 1].fen;
  const end = JSON.parse(W.position_info(fen));
  const lastWhite = moves.length % 2 === 1;
  const mate = !end.legal.length && !!end.check;
  const result = mate ? (lastWhite ? '1-0' : '0-1') : rnd() < 0.5 ? '1-0' : '0-1';
  const white = meWhite ? USER : opp, black = meWhite ? opp : USER;
  const winner = result === '1-0' ? white : black;
  const d = new Date(Date.UTC(2026, 10, day, 12, n % 60, 0));
  const ds = `${d.getUTCFullYear()}.${two(d.getUTCMonth() + 1)}.${two(d.getUTCDate())}`, ts = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:00`;
  const uuid = `${hex(8)}-${hex(4)}-11ef-${hex(4)}-${hex(12)}`;
  const movetext = moves.map((m, k) => `${k % 2 ? `${Math.floor(k / 2) + 1}...` : `${k / 2 + 1}.`} ${m.s} {[%clk 0:0${9 - Math.min(9, Math.floor(k / 3))}:${two(59 - (k % 60))}]}`).join(' ');
  return [
    ['Event', 'Live Chess'], ['Site', 'Chess.com'], ['Date', ds], ['Round', '-'], ['White', white], ['Black', black], ['Result', result],
    ['ECO', 'C20'], ['ECOUrl', 'https://www.chess.com/openings/Kings-Pawn-Opening'], ['UTCDate', ds], ['UTCTime', ts],
    ['WhiteElo', String(1200 + n * 7)], ['BlackElo', String(1210 + n * 5)], ['TimeControl', '600'],
    ['Termination', `${winner} won by ${mate ? 'checkmate' : 'resignation'}`], ['EndDate', ds], ['EndTime', ts], ['Link', `https://www.chess.com/game/live/${uuid}`],
  ].map(([k, v]) => `[${k} "${v}"]`).join('\n') + `\n\n${movetext} ${result}\n`;
}

const scholar = ['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6', 'h5f7'];
const pgns = [
  game({ ucis: scholar, meWhite: false, opp: 'opponent-a', day: 3 }),
  game({ ucis: scholar, meWhite: false, opp: 'opponent-b', day: 6 }),
  game({ ucis: scholar, meWhite: false, opp: 'opponent-c', day: 9 }),
  ...Array.from({ length: 6 }, (_, i) => game({ plies: 22 + i * 2, meWhite: i % 2 === 0, opp: `opponent-${i + 1}`, day: 12 + i })),
];
const variant = game({ plies: 10, meWhite: true, opp: 'opponent-v', day: 25 }).replace('[Event "Live Chess"]', '[Event "Live Chess"]\n[Variant "Chess960"]');
const STANDARD = pgns.length;
const files = [{ name: 'Fixture-Player games/', date: new Date() }, { name: 'Fixture-Player all games.pgn', data: [...pgns, variant].join('\n\n'), date: new Date() },
  ...pgns.map((p, i) => ({ name: `Fixture-Player games/${String(i + 1).padStart(4, '0')} game.pgn`, data: p, date: new Date() })), { name: 'notes.md', data: 'not a game', date: new Date() }];
fs.writeFileSync(ZIP, Buffer.from(await (await makeZip(files)).arrayBuffer()));

const server = spawn(process.execPath, ['serve.mjs', '--local', '--port', '8781'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(400);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const problems = [];
page.on('console', (m) => { const t = `[console.${m.type()}] ${m.text()} ${m.location()?.url || ''}`; if (['error', 'warning'].includes(m.type())) problems.push(t); });
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on('dialog', (d) => { problems.push('[dialog] ' + d.message()); d.dismiss(); });
const log = (...a) => console.log(...a);
const text = (sel) => page.$eval(sel, (e) => e.textContent);
const note = () => text('#manyNote');
async function waitFor(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return; await sleep(80); }
  throw new Error('timeout: ' + what);
}
const count = (store) => page.evaluate((name) => new Promise((resolve) => {
  const q = indexedDB.open('retrograde-games');
  q.onsuccess = () => { try { const c = q.result.transaction(name).objectStore(name).count(); c.onsuccess = () => { q.result.close(); resolve(c.result); }; } catch { q.result.close(); resolve(-1); } };
  q.onerror = () => resolve(-1);
}), store);
const runState = () => page.evaluate(() => { const r = window.__retro.many.state.run; return r ? { done: r.done, total: r.total, status: r.status } : null; });

const steps = {
  async empty() {
    await page.goto('http://localhost:8781/#setup', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.evaluate(() => new Promise((resolve) => { localStorage.clear(); const q = indexedDB.deleteDatabase('retrograde-games'); q.onsuccess = q.onerror = q.onblocked = () => resolve(); }));
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await openTab(page, 'many');
    await waitFor(async () => !(await page.$eval('#manyEmpty', (e) => e.hidden)), 5000, 'the empty note');
    log('empty:', await text('#manyEmpty'));
    if (!(await page.$eval('#manyPick', (e) => e.hidden))) throw new Error('the controls should wait for games');
  },
  async upload() {
    const input = await page.$('#manyFile');
    await input.uploadFile(ZIP);
    await waitFor(async () => /^Read /.test(await note()), 15000, 'the zip read');
    log('upload:', await note());
    if (!(await note()).includes(`(${STANDARD + 1} new)`) || !(await note()).includes(USER)) throw new Error('the zip should give every game once, for the right player');
    await waitFor(async () => !(await page.$eval('#manyPick', (e) => e.hidden)), 5000, 'the controls');
    await waitFor(async () => /Reviewing .* takes/.test(await text('#manyEstimate')), 60000, 'an estimate');
    log('estimate:', await text('#manyEstimate'));
    log('depths:', await page.$$eval('#manyDepth option', (x) => x.map((o) => o.textContent).join(' | ')));
    if (!/no limit/.test(await text('#manyEstimate'))) throw new Error('the estimate should say there is no limit and that it takes longer with more games');
    if (!(await text('#manyGo')).includes(`${STANDARD} games`)) throw new Error('the button should count the standard games only');
  },
  async run() {
    await page.select('#manyDepth', 'fast');
    const t = Date.now();
    await page.click('#manyGo');
    await waitFor(async () => (await runState()) != null, 5000, 'the run to start');
    const seen = new Set();
    await waitFor(async () => { seen.add((await text('#manyRun')).replace(/\d+/g, '#').slice(0, 40)); return /^Done/.test(await text('#manyRun')); }, 240000, 'the run to finish');
    log('run:', await text('#manyRun'), `(${((Date.now() - t) / 1000).toFixed(1)}s)`);
    if (![...seen].some((s) => /^Reviewed # of # games/.test(s))) throw new Error('the run should show its progress');
    const stored = await count('reviews'), evals = await count('evals');
    log('stored reviews:', stored, 'evaluations:', evals);
    if (stored !== STANDARD || evals !== STANDARD) throw new Error(`expected ${STANDARD} reviews stored`);
    const out = await text('#manyOut');
    for (const want of ['Your training plan', `From ${STANDARD} reviewed games`, 'Focus on these', 'Where the points go', 'By phase', 'Learn from the mistakes']) if (!out.includes(want)) throw new Error('the report should include: ' + want);
    const plan = await page.$$eval('.mn-plan > li h4', (x) => x.map((e) => e.textContent));
    log('plan:', plan.join(' | '));
    if (!plan.length) throw new Error('there should be a plan');
    if (!/you've played Nf6 in 3 games/.test(out)) throw new Error('the repeated opening mistake should be found');
    if ((await page.$$('.mn-item')).length < 3) throw new Error('mistakes should be listed');
  },
  async repeated() {
    await page.select('#manyFilter', 'repeated');
    await waitFor(async () => /played 3 times/.test(await text('.mn-list')), 3000, 'the repeated mistake');
    const first = (await page.$eval('.mn-item', (e) => e.textContent)).replace(/\s+/g, ' ').trim();
    log('repeated:', first.slice(0, 220));
    if (!/3… Nf6/.test(first)) throw new Error('the repeated mistake should be 3… Nf6');
    await page.click('.mn-item [data-mn="show"]');
    await waitFor(async () => /was a (blunder|mistake|miss)/.test(await text('#status')), 3000, 'the board');
    const arrows = await page.evaluate(() => window.__retro.board.arrows.map((a) => a.from + a.to + ':' + a.cls));
    log('board:', await text('#status'), arrows.join(' '));
    if (!arrows.includes('g8f6:a-threat') || arrows.length < 2) throw new Error('the board should draw the move played and the better one');
  },
  async cards() {
    await page.click('[data-mn="cards"]');
    await waitFor(() => page.evaluate(() => window.__retro.S.tab === 'puzzles'), 5000, 'Puzzles');
    const n = await page.evaluate(() => JSON.parse(localStorage.getItem('retrograde.puzzles.v1') || '{}').cards?.length ?? -1);
    log('cards in My mistakes:', n);
    await openTab(page, 'many');
    await waitFor(async () => (await page.$$('.mn-item')).length > 0, 5000, 'back on the page');
  },
  async review() {
    await page.select('#manyFilter', 'all');
    await sleep(100);
    const t = Date.now();
    await page.click('.mn-item [data-mn="open"]');
    await waitFor(() => page.evaluate(() => window.__retro.S.tab === 'review' && !!window.__retro.review.state.result), 30000, 'the review');
    const R = await page.evaluate(() => ({ view: window.__retro.review.state.view, ply: window.__retro.review.state.ply, depth: window.__retro.review.state.depth }));
    log('opened in Review in', Date.now() - t, 'ms', JSON.stringify(R));
    if (R.view !== 'moves' || R.depth !== 'fast') throw new Error('the review should open move by move with the saved evaluations');
    if (Date.now() - t > 6000) throw new Error('the saved evaluations should make the review instant');
    await openTab(page, 'many');
  },
  async resume() {
    await page.select('#manyDepth', 'quick');
    await waitFor(async () => /Review \d+ games/.test(await text('#manyGo')), 3000, 'a deeper run offered');
    await page.click('#manyGo');
    await waitFor(async () => ((await runState())?.done || 0) >= 1, 120000, 'one game at Quick');
    await page.click('#manyStop');
    await waitFor(async () => /^Stopped/.test(await text('#manyRun')), 10000, 'stopped');
    log('stopped:', await text('#manyRun'), '| button:', await text('#manyGo'));
    if (!/^Carry on: \d+ games to go/.test(await text('#manyGo'))) throw new Error('the button should offer to carry on');
    await page.select('#manyDepth', 'fast');
    await waitFor(async () => (await text('#manyGo')) === 'All reviewed', 3000, 'all reviewed at Fast');
  },
  async reload() {
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await waitFor(async () => /Your training plan/.test(await text('#manyOut')), 10000, 'the plan after a reload');
    log('after a reload:', (await text('#manyEstimate')).slice(0, 100));
  },
  async menus() {
    await page.click('#menu-search');
    await waitFor(() => page.$eval('#menu-search-list', (e) => !e.hidden), 2000, 'the Search menu');
    await page.keyboard.press('Escape');
    await waitFor(() => page.$eval('#menu-search-list', (e) => e.hidden), 2000, 'Escape closes it');
    await page.focus('#menu-train');
    await page.keyboard.press('ArrowDown');
    await waitFor(() => page.evaluate(() => document.activeElement?.closest('#menu-train-list') != null), 2000, 'focus in the Train menu');
    await page.keyboard.press('ArrowDown');
    const focused = await page.evaluate(() => document.activeElement?.dataset.tab);
    await page.keyboard.press('Enter');
    await waitFor(() => page.evaluate((t) => window.__retro.S.tab === t, focused), 3000, 'Enter opens the page');
    const state = await page.evaluate(() => ({ current: document.querySelector('#tabs [aria-current=page]')?.dataset.tab, on: [...document.querySelectorAll('#tabs .tab-group.on')].map((g) => g.dataset.group), open: [...document.querySelectorAll('.tab-menu')].some((m) => !m.hidden) }));
    log('keyboard picked', focused, JSON.stringify(state));
    if (state.current !== focused || state.on.join() !== 'train' || state.open) throw new Error('the menu should close and mark the page');
    await page.click('#menu-games');
    await page.mouse.click(700, 600);
    await waitFor(() => page.$eval('#menu-games-list', (e) => e.hidden), 2000, 'a click outside closes the menu');
    await openTab(page, 'many');
  },
  async look() {
    await page.setViewport({ width: 1280, height: 900 });
    await page.click('.mn-item [data-mn="show"]');
    await sleep(300);
    await page.screenshot({ path: 'out/many-desktop.png' });
    await page.click('#menu-games');
    await sleep(150);
    await page.screenshot({ path: 'out/many-menu.png', clip: { x: 0, y: 0, width: 1280, height: 420 } });
    await page.keyboard.press('Escape');
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await sleep(200);
    await page.click('#menu-games');
    await sleep(150);
    await page.screenshot({ path: 'out/many-dark.png' });
    await page.keyboard.press('Escape');
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await waitFor(async () => /Your training plan/.test(await text('#manyOut')), 10000, 'the plan on a phone');
    await page.screenshot({ path: 'out/many-phone.png', fullPage: true });
    await page.tap('#menu-games');
    await sleep(150);
    await page.screenshot({ path: 'out/many-phone-menu.png' });
    await page.setViewport({ width: 1440, height: 1000 });
  },
  async unreadable() {
    await page.goto('http://localhost:8781/#many', { waitUntil: 'load' });
    await waitFor(async () => !(await page.$eval('#manyPick', (e) => e.hidden)), 10000, 'the controls');
    const bad = game({ plies: 8, meWhite: true, opp: 'opponent-x', day: 27 }).replace(/\n\n1\. \S+/, '\n\n1. Ke5');
    const file = path.resolve('out/many-bad.pgn');
    fs.writeFileSync(file, bad);
    await (await page.$('#manyFile')).uploadFile(file);
    await waitFor(async () => /^Read /.test(await note()), 15000, 'the bad file read');
    log('bad upload:', await note());
    await waitFor(async () => /1 game/.test(await text('#manyGo')), 10000, 'one game to go');
    await page.click('#manyGo');
    await waitFor(async () => /^Done/.test(await text('#manyRun')), 60000, 'the run');
    log('run:', await text('#manyRun'));
    if (!/couldn't be read/.test(await text('#manyRun'))) throw new Error('the run should say a game could not be read');
    await waitFor(async () => page.$eval('#manyGo', (e) => e.hidden), 5000, 'nothing left to review');
    await page.reload({ waitUntil: 'load' });
    await waitFor(async () => !(await page.$eval('#manyPick', (e) => e.hidden)), 10000, 'the controls after a reload');
    await waitFor(async () => /reviewed at/.test(await text('#manyEstimate')), 10000, 'the all-reviewed note');
    log('after reload:', await text('#manyEstimate'));
    if (!(await page.$eval('#manyGo', (e) => e.hidden))) throw new Error('the unreadable game should not be offered again after a reload');
    if (!/couldn't be read/.test(await text('#manyEstimate'))) throw new Error('the note should mention the game that could not be read');
  },
};

const only = process.argv.slice(2);
let failed = 0;
try {
  for (const [name, fn] of Object.entries(steps)) {
    if (only.length && !only.includes(name)) continue;
    const t = Date.now();
    try { await fn(); log('✓', name, `(${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (e) { failed++; log('✗', name, e.message, '| note:', await note().catch(() => '')); await page.screenshot({ path: `out/fail-many-${name}.png` }); }
  }
} finally {
  console.log(problems.length ? 'PROBLEMS:\n' + [...new Set(problems)].join('\n') : 'No console errors.');
  await browser.close();
  server.kill();
}
process.exit(failed || problems.length ? 1 : 0);
