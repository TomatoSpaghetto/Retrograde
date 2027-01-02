import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { openTab } from './tabs.mjs';
import { startRelay } from './relay.mjs';

const PORT = 8797;
const BASE = `http://localhost:${PORT}/`;
const server = spawn(process.execPath, ['serve.mjs', '--local', '--port', String(PORT)], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(400);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const problems = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) problems.push(`[console.${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
const log = (...a) => console.log(...a);
const text = (sel) => page.$eval(sel, (e) => e.textContent).catch(() => '');
async function waitFor(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return; await sleep(60); }
  throw new Error('timeout: ' + what);
}
const moves = () => page.evaluate(() => window.__retro.S.game.moves.map((m) => m.s).join(' '));
const duel = () => page.evaluate(() => { const M = window.__retro.S.duel; return M && { over: M.over, run: M.clock.run, w: window.__retro.match.remaining('w'), b: window.__retro.match.remaining('b'), ask: M.ask, paused: M.paused }; });
const orient = () => page.evaluate(() => window.__retro.board.orientation);
async function move(u) {
  await page.click(`.sq[data-sq="${u.slice(0, 2)}"]`);
  await page.click(`.sq[data-sq="${u.slice(2, 4)}"]`);
}
const visible = (sel) => page.$eval(sel, (e) => !!(e.offsetWidth || e.offsetHeight) && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden').catch(() => false);

async function startPass(tc = '180+2', flip = true, fen = null) {
  await page.goto(BASE + '#setup', { waitUntil: 'load' });
  await page.evaluate(() => window.__retro?.match?.end());
  await page.waitForSelector('.sq[data-sq="e4"]');
  await openTab(page, 'play');
  await openTab(page, 'pass');
  await page.waitForSelector('#passStart', { visible: true });
  const fresh = await page.evaluate(() => { const S = window.__retro.S; return S.game.moves.length === 0 && S.game.start.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w'); });
  if (!fresh) throw new Error('opening Pass and play should show the starting position');
  await page.select('#passClock', tc);
  await page.$eval('#passFlip', (e, f) => { if (e.checked !== f) e.click(); }, flip);
  if (fen) {
    const [b, i] = tc.split('+').map(Number);
    await page.evaluate((tc, flip, fen) => window.__retro.match.start({ kind: 'pass', tc, flip, start: fen }), { base: b * 1000, inc: i * 1000 }, flip, fen);
  } else await page.click('#passStart');
  await waitFor(() => page.evaluate(() => !!window.__retro.S.duel), 3000, 'the match to start');
}

const contexts = [];
async function player(name, tc, looks, relays) {
  const ctx = await browser.createBrowserContext();
  contexts.push(ctx);
  const p = await ctx.newPage();
  await p.setViewport({ width: 1280, height: 900 });
  p.on('pageerror', (e) => problems.push(`[pageerror ${name}] ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text()) && !/^WebSocket connection to '[^']+' failed/.test(m.text())) problems.push(`[console ${name}] ${m.text()}`); });
  await p.goto(BASE + '#online', { waitUntil: 'load' });
  await p.waitForSelector('.sq[data-sq="e4"]');
  await p.evaluate((name, tc, relays, looks) => {
    localStorage.setItem('retrograde.online.v1', JSON.stringify({ name, tc, relays: relays || undefined }));
    if (looks) localStorage.setItem('retrograde.looks.v1', JSON.stringify(looks));
  }, name, tc, relays, looks);
  await p.reload({ waitUntil: 'load' });
  await p.waitForSelector('.sq[data-sq="e4"]');
  await p.waitForSelector('#onFind', { visible: true });
  return p;
}
const od = (p) => p.evaluate(() => { const M = window.__retro.S.duel; return M ? { me: M.me, over: M.over?.text || null, ask: M.ask?.type || null, sent: M.sent?.type || null, moves: window.__retro.S.game.moves.map((m) => m.u).join(' '), w: Math.round(window.__retro.match.remaining('w')), b: Math.round(window.__retro.match.remaining('b')), names: M.names } : null; });
async function omove(p, u) {
  await p.click(`.sq[data-sq="${u.slice(0, 2)}"]`);
  await p.click(`.sq[data-sq="${u.slice(2, 4)}"]`);
}
async function pair(T, tcA = '180+2', tcB = '180+2', looksA = null, looksB = null, relays = T.port ? [`ws://localhost:${T.port}`] : null) {
  const A = await player('Alice', tcA, looksA, relays);
  const B = await player('Bruno', tcB, looksB, relays);
  await A.click('#onFind');
  await B.click('#onFind');
  if (T.awayTab) await B.evaluate((t) => { location.hash = '#' + t; }, T.awayTab);
  T.pages = [A, B];
  const t = Date.now();
  await waitFor(async () => (await od(A)) && (await od(B)), 25000, 'the two players to be paired');
  log(`paired in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  const a = await od(A), b = await od(B);
  if (a.me === b.me) throw new Error('both players got the same colour');
  const white = a.me === 'w' ? A : B, black = a.me === 'w' ? B : A;
  return { A, B, white, black };
}

const liveOnly = new Set(['live']);
const onlineSteps = {
  async live(T) {
    const { A, B, white, black } = await pair(T, '1800+20', '1800+20', null, null, null);
    const relays = await A.evaluate(() => window.__retro.online.state.pool.status());
    log(`relays connected: ${relays.open} of ${relays.total}`, relays.urls.filter((u) => !u.open).map((u) => u.url + ' ' + u.error).join(', '));
    const line = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6'];
    const times = [];
    for (const [i, u] of line.entries()) {
      const p = i % 2 ? black : white, q = i % 2 ? white : black;
      const t = Date.now();
      await omove(p, u);
      await waitFor(async () => (await od(q)).moves === line.slice(0, i + 1).join(' '), 20000, `${u} to arrive through the public relays`);
      times.push(Date.now() - t);
      await sleep(300);
    }
    log('move delivery times (ms):', times.join(', '));
    await white.click('[data-m="takeback"]');
    await waitFor(async () => (await od(black)).ask === 'takeback', 15000, 'the takeback request');
    await black.click('[data-m="yes"]');
    await waitFor(async () => (await od(white)).moves === line.slice(0, 4).join(' ') && (await od(black)).moves === line.slice(0, 4).join(' '), 15000, 'the takeback on both screens');
    log('takeback agreed through the public relays');
    await omove(white, 'f1c4');
    await waitFor(async () => (await od(black)).moves.endsWith('f1c4'), 20000, 'Bc4 to arrive');
    const x = await od(white), y = await od(black);
    log('clocks on White:', x.w, x.b, '| on Black:', y.w, y.b);
    if (Math.abs(x.w - y.w) > 3000 || Math.abs(x.b - y.b) > 3000) throw new Error('clocks disagree');
    await black.click('[data-m="resign"]');
    await black.waitForSelector('[data-m="resign-yes"]');
    await black.click('[data-m="resign-yes"]');
    await waitFor(async () => !!(await od(white)).over, 15000, 'the resignation');
    log('White sees:', (await od(white)).over);
    await A.close(); await B.close();
  },
  async online(T) {
    const relay = T.start();
    const { A, B, white, black } = await pair(T, '180+2', 'any', { set: 'neon', white: '#ffc2f4', black: '#35104f', board: 'neon' }, { set: 'wood', white: '#efd3a3', black: '#4a2c1a', board: 'maple' });
    const a = await od(A);
    log('Alice is', a.me, '| names', JSON.stringify(a.names));
    if (a.names.w === a.names.b) throw new Error('names should differ');
    const looksOnA = await A.evaluate(() => window.__retro.board.looks);
    const bSide = a.me === 'w' ? 'b' : 'w';
    if (looksOnA?.[bSide]?.set !== 'wood' || looksOnA?.[a.me]?.set !== 'neon') throw new Error('each side should show its own player\'s pieces: ' + JSON.stringify(looksOnA));
    const boardA = await A.evaluate(() => document.documentElement.dataset.board), boardB = await B.evaluate(() => document.documentElement.dataset.board);
    if (boardA !== 'neon' || boardB !== 'maple') throw new Error('each player keeps their own board');
    if (!(await black.evaluate(() => !window.__retro.board.movable))) throw new Error('Black should not be able to move first');
    await omove(white, 'e2e4');
    await waitFor(async () => (await od(black)).moves === 'e2e4', 8000, 'Black to see 1. e4');
    await sleep(600);
    await omove(black, 'e7e5');
    await waitFor(async () => (await od(white)).moves === 'e2e4 e7e5', 8000, 'White to see 1... e5');
    const cw = await od(white), cb = await od(black);
    log('clocks on White:', cw.w, cw.b, '| on Black:', cb.w, cb.b);
    if (Math.abs(cw.b - cb.b) > 2500) throw new Error('the two screens disagree about Black\'s clock');
    await omove(white, 'g1f3');
    await waitFor(async () => (await od(black)).moves.endsWith('g1f3'), 8000, 'Black to see 2. Nf3');
    await white.click('[data-m="takeback"]');
    await waitFor(async () => (await od(black)).ask === 'takeback', 8000, 'the takeback request to arrive');
    await black.waitForSelector('[data-m="yes"]');
    await black.click('[data-m="yes"]');
    await waitFor(async () => (await od(white)).moves === 'e2e4 e7e5' && (await od(black)).moves === 'e2e4 e7e5', 8000, 'both to take back Nf3');
    log('takeback agreed on both screens');
    relay.kick();
    await sleep(300);
    await omove(white, 'b1c3');
    await waitFor(async () => (await od(black)).moves.endsWith('b1c3'), 15000, 'the move to arrive after the relay dropped everyone');
    log('move delivered after a dropped connection');
    await black.click('[data-m="draw"]');
    await waitFor(async () => (await od(white)).ask === 'draw', 8000, 'the draw offer');
    await white.click('[data-m="no"]');
    await waitFor(async () => !(await od(black)).sent, 8000, 'the decline to arrive');
    await black.click('[data-m="resign"]');
    await black.waitForSelector('[data-m="resign-yes"]');
    await black.click('[data-m="resign-yes"]');
    await waitFor(async () => !!(await od(white)).over, 8000, 'White to see the resignation');
    log('White sees:', (await od(white)).over, '| Black sees:', (await od(black)).over);
    await white.click('[data-m="rematch"]');
    await black.waitForSelector('[data-m="rematch"]');
    await waitFor(async () => /Accept rematch/.test(await black.$eval('[data-m="rematch"]', (e) => e.textContent)), 8000, 'the rematch request');
    await black.click('[data-m="rematch"]');
    await waitFor(async () => { const x = await od(white), y = await od(black); return x && y && !x.over && !y.over && !x.moves && !y.moves; }, 8000, 'the rematch to start');
    const x = await od(white);
    log('rematch: the old White now plays', x.me);
    if (x.me !== 'b') throw new Error('colours should swap in a rematch');
    const newWhite = black;
    await omove(newWhite, 'd2d4');
    await waitFor(async () => (await od(white)).moves === 'd2d4', 8000, 'the first move of the rematch');
    await A.close(); await B.close();
  },
  async rejoin(T) {
    const relay = T.start();
    const { white, black } = await pair(T, '300+0', '300+0');
    await omove(white, 'e2e4');
    await waitFor(async () => (await od(black)).moves === 'e2e4', 8000, 'Black to see 1. e4');
    await black.reload({ waitUntil: 'load' });
    await black.waitForSelector('.sq[data-sq="e4"]');
    await black.waitForSelector('[data-on="rejoin"]', { timeout: 8000 });
    await black.click('[data-on="rejoin"]');
    await waitFor(async () => (await od(black))?.moves === 'e2e4', 8000, 'Black to be back in the game');
    await omove(black, 'c7c5');
    await waitFor(async () => (await od(white)).moves === 'e2e4 c7c5', 10000, 'White to see the move made after rejoining');
    await omove(white, 'g1f3');
    await waitFor(async () => (await od(black)).moves === 'e2e4 c7c5 g1f3', 10000, 'the rejoined player to keep getting moves');
    log('rejoined and carried on');
    const bad = await black.evaluate(() => {
      const S = window.__retro.S;
      S.game.moves.push({ u: 'd8d1', s: 'Qxd1', fen: S.game.moves[S.game.moves.length - 1].fen });
      window.__retro.online.localMove('d8d1', S.duel.me);
      return true;
    });
    await sleep(2500);
    if ((await od(white)).moves !== 'e2e4 c7c5 g1f3') throw new Error('an illegal move from the opponent must be ignored');
    log('an illegal move was ignored');
    await black.evaluate(() => {
      const S = window.__retro.S;
      S.game.moves.pop();
      const f = S.game.moves[S.game.moves.length - 1].fen;
      S.game.moves.push({ u: 'b8c6', s: 'Nc6', fen: f }, { u: 'f1b5', s: 'Bb5', fen: f });
      window.__retro.online.localMove('f1b5', S.duel.me);
    });
    await sleep(2500);
    if ((await od(white)).moves !== 'e2e4 c7c5 g1f3') throw new Error('an opponent must not be able to play moves for the other side');
    log('a move list that plays for both sides was ignored');
    if (relay.stats.bad) throw new Error(`${relay.stats.bad} events had bad signatures`);
    log('relay stats:', JSON.stringify(relay.stats));
  },
  async crossing(T) {
    const relay = T.start();
    const { white, black } = await pair(T, '600+0', '600+0');
    const line = ['e2e4', 'e7e5', 'g1f3', 'b8c6'];
    for (const [i, u] of line.entries()) {
      const p = i % 2 ? black : white, q = i % 2 ? white : black;
      await omove(p, u);
      await waitFor(async () => (await od(q)).moves === line.slice(0, i + 1).join(' '), 8000, `${u} to arrive`);
      await sleep(250);
    }
    const whitePk = await white.evaluate(() => window.__retro.online.state.keys.pk);
    await white.click('[data-m="takeback"]');
    await waitFor(async () => (await od(black)).ask === 'takeback', 8000, 'the takeback request');
    relay.hold((ev) => ev.pubkey === whitePk);
    await omove(white, 'f1c4');
    await waitFor(async () => (await od(white)).moves.endsWith('f1c4'), 3000, 'White to play Bc4 locally');
    await black.click('[data-m="yes"]');
    await waitFor(async () => (await od(black)).moves === 'e2e4 e7e5', 5000, 'Black to take back two moves');
    await waitFor(async () => (await od(white)).moves === 'e2e4 e7e5', 8000, 'White to go back as well, dropping Bc4');
    relay.release();
    await sleep(1500);
    if ((await od(black)).moves !== 'e2e4 e7e5') throw new Error('a move from before the takeback came back: ' + (await od(black)).moves);
    log('takeback that crossed a move: both screens agree');
    await omove(white, 'd2d4');
    await waitFor(async () => (await od(black)).moves === 'e2e4 e7e5 d2d4', 8000, 'play to carry on after the takeback');
    await sleep(300);
    await omove(black, 'e5d4');
    await waitFor(async () => (await od(white)).moves === 'e2e4 e7e5 d2d4 e5d4', 8000, 'the reply');
    await sleep(300);
    await white.click('[data-m="draw"]');
    await omove(white, 'd1d4');
    await waitFor(async () => (await od(black)).moves.endsWith('d1d4') && (await od(black)).ask === 'draw', 8000, 'the draw offer to stay open after the move');
    await black.click('[data-m="yes"]');
    await waitFor(async () => /Draw agreed/.test((await od(white)).over || '') && /Draw agreed/.test((await od(black)).over || ''), 8000, 'both to agree the draw');
    log('draw offer made before a move, accepted after it: both screens agree');
    await black.click('[data-m="leave"]');
    await waitFor(async () => /Opponent left/.test(await white.$eval('[data-m="rematch"]', (e) => e.textContent).catch(() => '')), 8000, 'White to see that Black left');
    log('leaving after the game shows on the other screen');
    await white.close(); await black.close();
  },
  async clocks(T) {
    T.start();
    T.awayTab = 'review';
    let { white, black } = await pair(T, '180+0', '180+0');
    const tabs = await Promise.all([white, black].map((p) => p.evaluate(() => window.__retro.S.tab)));
    if (tabs.some((t) => t !== 'play')) throw new Error('a player on another tab should be taken to Play when the game starts: ' + tabs);
    await white.click('[data-m="abort"]');
    await waitFor(async () => /aborted/.test((await od(black)).over || ''), 8000, 'the abort to arrive');
    log('abort before the first moves:', (await od(black)).over);
    await white.click('[data-m="rematch"]');
    await black.waitForSelector('[data-m="rematch"]');
    await waitFor(async () => /Accept rematch/.test(await black.$eval('[data-m="rematch"]', (e) => e.textContent)), 8000, 'the rematch request');
    await black.click('[data-m="rematch"]');
    await waitFor(async () => { const x = await od(white), y = await od(black); return x && y && !x.over && !y.over; }, 8000, 'the rematch to start');
    [white, black] = [black, white];
    await omove(white, 'e2e4');
    await waitFor(async () => (await od(black)).moves === 'e2e4', 8000, '1. e4');
    await sleep(300);
    await omove(black, 'e7e5');
    await waitFor(async () => (await od(white)).moves === 'e2e4 e7e5', 8000, '1... e5');
    await white.evaluate(() => { const k = window.__retro.match.state.clock; k.w = 1200; k.t0 = performance.now(); });
    await waitFor(async () => /ran out of time/.test((await od(black)).over || ''), 8000, 'Black to see White run out of time');
    log('White sees:', (await od(white)).over, '| Black sees:', (await od(black)).over);
    await white.close(); await black.close();
  },
  async away(T) {
    const relay = T.start();
    const { white, black } = await pair(T, '600+0', '600+0');
    await omove(white, 'e2e4');
    await waitFor(async () => (await od(black)).moves === 'e2e4', 8000, '1. e4');
    await sleep(300);
    await omove(black, 'e7e5');
    await waitFor(async () => (await od(white)).moves === 'e2e4 e7e5', 8000, '1... e5');
    await black.evaluate(() => { const O = window.__retro.online.state; clearInterval(O.pingTimer); clearInterval(O.gameTimer); });
    await sleep(12000);
    const fresh = await white.evaluate(() => Date.now() - window.__retro.online.state.game.lastSeen);
    log(`with its timers stopped, Black still answered: last heard ${fresh} ms ago`);
    if (fresh > 7000) throw new Error('a page whose timers are throttled should still answer keep-alives');
    const blackPk = await black.evaluate(() => window.__retro.online.state.keys.pk);
    relay.hold((ev) => ev.pubkey === blackPk);
    await white.evaluate(() => { window.__retro.online.state.game.lastSeen = Date.now() - 61000; });
    await white.waitForSelector('[data-m="claim-win"]', { timeout: 5000 });
    log('prompt:', await white.$eval('.match-ask p', (e) => e.textContent));
    if (await white.evaluate(() => !!window.__retro.S.duel.over)) throw new Error('the game must not end by itself');
    await white.click('[data-m="claim-win"]');
    await waitFor(async () => /You win/.test((await od(white)).over || ''), 3000, 'the claimed win');
    relay.release();
    await waitFor(async () => /claimed the win/.test((await od(black)).over || ''), 15000, 'Black to hear about the claim');
    log('White sees:', (await od(white)).over, '| Black sees:', (await od(black)).over);
    await white.close(); await black.close();
  },
  async tabs(T) {
    T.start();
    const ctx = await browser.createBrowserContext();
    contexts.push(ctx);
    const open = async (name) => {
      const p = await ctx.newPage();
      await p.setViewport({ width: 1100, height: 800 });
      p.on('pageerror', (e) => problems.push(`[pageerror ${name}] ${e.message}`));
      await p.goto(BASE + '#online', { waitUntil: 'load' });
      await p.evaluate((relays) => localStorage.setItem('retrograde.online.v1', JSON.stringify({ name: 'Same browser', tc: '600+5', relays })), [`ws://localhost:${T.port}`]);
      await p.reload({ waitUntil: 'load' });
      await p.waitForSelector('#onFind', { visible: true });
      return p;
    };
    const A = await open('tab A'), B = await open('tab B');
    T.pages = [A, B];
    await A.bringToFront(); await A.click('#onFind');
    await B.bringToFront(); await B.click('#onFind');
    await waitFor(async () => (await od(A)) && (await od(B)), 25000, 'two tabs of one browser to be paired');
    const white = (await od(A)).me === 'w' ? A : B, black = white === A ? B : A;
    await white.bringToFront();
    await omove(white, 'e2e4');
    await waitFor(async () => (await od(black)).moves === 'e2e4', 8000, '1. e4 to reach the tab in the background');
    await black.bringToFront();
    await black.reload({ waitUntil: 'load' });
    await black.waitForSelector('[data-on="rejoin"]', { timeout: 8000 });
    await black.click('[data-on="rejoin"]');
    await waitFor(async () => (await od(black))?.moves === 'e2e4', 8000, 'the reloaded tab to be back in its game');
    if ((await od(black)).me !== 'b') throw new Error('the reloaded tab took the other tab\'s side');
    await omove(black, 'e7e5');
    await waitFor(async () => (await od(white)).moves === 'e2e4 e7e5', 10000, 'the move after rejoining');
    log('two tabs of one browser: reloaded tab rejoined its own side and play went on');
    await A.close(); await B.close();
  },
  async lossy(T) {
    const relay = T.start({ drop: 0.35, delay: 120 });
    const { white, black } = await pair(T, '600+0', '600+0', null, null, [`ws://localhost:${T.port}`, 'ws://localhost:8796']);
    const line = ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'b1c3', 'f8b4', 'd1c2', 'e8g8'];
    const t = Date.now();
    for (const [i, u] of line.entries()) {
      const p = i % 2 ? black : white, q = i % 2 ? white : black;
      await omove(p, u);
      await waitFor(async () => (await od(q)).moves === line.slice(0, i + 1).join(' '), 30000, `${u} to arrive through a lossy relay`);
    }
    log(`8 moves through a relay dropping 35% with a dead second relay: ${((Date.now() - t) / 1000).toFixed(1)}s`, JSON.stringify(relay.stats));
    const x = await od(white), y = await od(black);
    if (Math.abs(x.w - y.w) > 5000 || Math.abs(x.b - y.b) > 5000) throw new Error(`clocks drifted apart: ${JSON.stringify([x.w, x.b, y.w, y.b])}`);
    await white.close(); await black.close();
  },
};

const steps = {
  async menu() {
    await page.goto(BASE + '#play', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.evaluate(() => window.__retro?.match?.end());
    await openTab(page, 'play');
    await page.evaluate(() => { document.getElementById('playSetup').open = true; });
    await page.click('[data-opp="none"]');
    await page.click('#newGame');
    await move('e2e4'); await sleep(150); await move('c7c5'); await sleep(150);
    const cpu = await moves();
    const items = await page.$$eval('#menu-play-list [role=menuitem] b', (b) => b.map((x) => x.textContent));
    log('Play menu:', items.join(' | '));
    if (items.join('|') !== 'Play the computer|Pass and play|Online') throw new Error('the Play menu should list the three ways to play');
    for (const [tab, title] of [['pass', 'Pass and play'], ['online', 'Online']]) {
      await openTab(page, tab);
      await sleep(150);
      const st = await page.evaluate(() => {
        const S = window.__retro.S;
        const shown = (id) => { const e = document.getElementById(id); return !!e && !!(e.offsetWidth || e.offsetHeight) && getComputedStyle(e).visibility !== 'hidden'; };
        return { hash: location.hash, moves: S.game.moves.length, start: S.game.start.split(' ')[0], orient: window.__retro.board.orientation, title: document.getElementById('playTitle').textContent,
          bulk: ['hint', 'coachOn', 'evalOn', 'engineInfo', 'playSetup', 'oppSeg', 'reviewPlay', 'copyMoves', 'evalbar'].filter(shown), pass: shown('passOpts'), online: shown('onlineOpts'), movable: !!window.__retro.board.movable, analysing: !!window.__retro.S.analysis?.running };
      });
      log(tab, JSON.stringify(st));
      if (st.hash !== '#' + tab || st.title !== title) throw new Error(`${tab}: wrong page`);
      if (st.moves || st.start !== 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR') throw new Error(`${tab}: the board should be reset to the starting position`);
      if (st.bulk.length) throw new Error(`${tab}: these should be hidden: ${st.bulk}`);
      if (st.pass !== (tab === 'pass') || st.online !== (tab === 'online')) throw new Error(`${tab}: the wrong options are shown`);
      if (st.movable) throw new Error(`${tab}: pieces shouldn't move before a game starts`);
      await openTab(page, 'play');
      await sleep(150);
      if ((await moves()) !== cpu) throw new Error(`coming back from ${tab} should bring back the game against the computer: ${await moves()}`);
    }
    log('the computer game came back after each:', cpu);
    await openTab(page, 'pass');
    await page.click('#passStart');
    await move('d2d4'); await sleep(200);
    await openTab(page, 'online');
    await sleep(200);
    const kept = await page.evaluate(() => ({ hash: location.hash, live: !!window.__retro.S.duel && !window.__retro.S.duel.over, moves: window.__retro.S.game.moves.map((m) => m.u).join(' ') }));
    if (kept.hash !== '#pass' || !kept.live || kept.moves !== 'd2d4') throw new Error('switching to Online mid-game should keep the pass-and-play game: ' + JSON.stringify(kept));
    log('switching mid-game is refused:', await page.$eval('#toast', (e) => e.textContent).catch(() => ''));
    await page.evaluate(() => window.__retro.match.end());
  },
  async pass() {
    await startPass('180+2', true);
    if (!(await page.evaluate(() => document.body.classList.contains('locked')))) throw new Error('help should be locked during the game');
    for (const sel of ['#evalbar', '#hint', '#engineLines', '[data-pane=play] .chips-scroll', '#reviewPlay']) if (await visible(sel)) throw new Error(`${sel} should be hidden during the game`);
    if (!(await visible('#seatTop')) || !(await visible('#seatBottom'))) throw new Error('the player bars should show');
    log('clocks at start:', await text('#seatTop .seat-clock'), await text('#seatBottom .seat-clock'));
    await move('e2e4');
    await waitFor(async () => (await orient()) === 'black', 2000, 'the board to turn for Black');
    let d = await duel();
    if (d.run !== 'b' || Math.round(d.w) !== 180000) throw new Error('after White\'s first move only Black\'s clock should run: ' + JSON.stringify(d));
    await sleep(700);
    await move('e7e5');
    await waitFor(async () => (await orient()) === 'white', 2000, 'the board to turn back for White');
    d = await duel();
    log('after 1. e4 e5:', Math.round(d.w), Math.round(d.b));
    if (d.run !== 'w' || d.b < 180000 || d.b > 182000) throw new Error('Black should have about 3:01 after the increment: ' + JSON.stringify(d));
    await page.click('[data-m="takeback"]');
    await page.waitForSelector('.match-ask');
    log('takeback prompt:', await text('.match-ask p'));
    if (!/Black would like to take back e5\. White, do you agree\?/.test(await text('.match-ask p'))) throw new Error('unexpected takeback prompt');
    if (await page.evaluate(() => !!window.__retro.board.movable)) throw new Error('no moves while a question is open');
    await page.click('[data-m="yes"]');
    await waitFor(async () => (await moves()) === 'e4', 2000, 'the takeback');
    if ((await duel()).run !== 'b') throw new Error('Black\'s clock should run again after the takeback');
    await waitFor(async () => (await orient()) === 'black' || true, 100, '');
    await move('e7e5');
    await sleep(450);
    await move('g1f3');
    await sleep(450);
    await page.click('[data-m="draw"]');
    await page.waitForSelector('.match-ask');
    log('draw prompt:', await text('.match-ask p'));
    await page.click('[data-m="no"]');
    if ((await duel()).over) throw new Error('declining should keep the game going');
    await page.click('[data-m="resign"]');
    await page.waitForSelector('[data-m="resign-yes"][data-side="b"]');
    await page.click('[data-m="resign-yes"][data-side="b"]');
    await waitFor(async () => !!(await duel())?.over, 2000, 'the result');
    log('result:', await text('.match-result'));
    if (!/Black resigned\. White wins\./.test(await text('.match-result'))) throw new Error('wrong result text');
    if (await page.evaluate(() => document.body.classList.contains('locked'))) throw new Error('help should unlock after the game');
    if (!(await visible('#reviewPlay'))) throw new Error('Review this game should be back after the game');
    if (!(await visible('[data-m="again"]'))) throw new Error('Play again should show');
  },
  async lock() {
    await startPass('', false);
    await move('e2e4');
    const review = await page.evaluate(() => window.__retro.review && window.__retro.S.duel && !document.querySelector('#reviewPlay').offsetWidth);
    if (!review) throw new Error('Review this game should be hidden');
    await openTab(page, 'play');
    if ((await page.evaluate(() => window.__retro.S.opp)) !== 'pass' || (await page.evaluate(() => location.hash)) !== '#pass') throw new Error('the opponent should not change mid-game');
    const seatClock = await text('#seatBottom .seat-clock');
    if (seatClock) throw new Error('no clock should show without a time control');
    if ((await orient()) !== 'white') throw new Error('without turning, the board stays put');
    await page.click('[data-m="resign"]');
    await page.click('[data-m="abandon"]');
    await waitFor(async () => !!(await duel())?.over, 2000, 'the game to end');
    log('ended:', await text('.match-result'));
    await page.click('[data-m="done"]');
    await waitFor(() => page.evaluate(() => !window.__retro.S.duel), 2000, 'the match to close');
    if (await visible('#seatTop')) throw new Error('the player bars should go after Done');
  },
  async flag() {
    await startPass('60+0', false);
    await move('e2e4'); await sleep(200); await move('e7e5'); await sleep(200);
    await page.evaluate(() => { const M = window.__retro.S.duel; M.clock.w = 700; M.clock.t0 = performance.now(); });
    await waitFor(async () => !!(await duel())?.over, 3000, 'the flag');
    log('flag:', await text('.match-result'));
    if (!/White ran out of time\. Black wins\./.test(await text('.match-result'))) throw new Error('wrong flag result');
    await startPass('60+0', false, '8/8/8/4k3/8/8/8/R3K3 w - - 0 1');
    await move('a1a2'); await sleep(200); await move('e5e4'); await sleep(200);
    log('moves:', await moves());
    await page.evaluate(() => { const M = window.__retro.S.duel; M.clock.w = 600; M.clock.t0 = performance.now(); });
    await waitFor(async () => !!(await duel())?.over, 3000, 'the second flag');
    log('flag vs a lone king:', await text('.match-result'));
    if (!/White ran out of time, but Black can't checkmate, so it's a draw\./.test(await text('.match-result'))) throw new Error('a lone king can\'t win on time');
  },
  async pause() {
    await startPass('300+0', false);
    await move('e2e4');
    await sleep(300);
    await page.click('[data-m="pause"]');
    const a = (await duel()).b;
    await sleep(800);
    const b = (await duel()).b;
    if (Math.abs(a - b) > 5) throw new Error('the clock should stop while paused');
    if (await page.evaluate(() => !!window.__retro.board.movable)) throw new Error('no moves while paused');
    await page.click('[data-m="pause"]');
    await sleep(500);
    const c = (await duel()).b;
    if (!(c < b - 300)) throw new Error('the clock should run again after Resume');
    log('paused at', Math.round(a), 'resumed to', Math.round(c));
  },
  async checkmate() {
    await startPass('180+0', false);
    for (const u of ['f2f3', 'e7e5', 'g2g4', 'd8h4']) { await move(u); await sleep(250); }
    await waitFor(async () => !!(await duel())?.over, 2000, 'checkmate to end the game');
    log('mate:', await text('.match-result'));
    if (!/Checkmate.*Black wins/.test(await text('.match-result'))) throw new Error('wrong mate text');
    if ((await duel()).run) throw new Error('clocks should stop at checkmate');
  },
};

const only = process.argv.slice(2);
const wanted = (name) => (!only.length && !liveOnly.has(name)) || only.includes(name);
let failed = 0;
async function run(name, fn, T = null) {
  const t = Date.now();
  try { await fn(T); log('✓', name, `(${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (e) {
    failed++;
    log('✗', name, e.message);
    const shot = (p, path) => Promise.race([p.screenshot({ path }).catch(() => {}), sleep(5000)]);
    if (!T) await shot(page, `out/fail-duel-${name}.png`);
    for (const [i, p] of (T?.pages || []).entries()) await shot(p, `out/fail-duel-${name}-${i ? 'bruno' : 'alice'}.png`);
  }
}
const relays = [];
try {
  const online = Object.entries(onlineSteps).filter(([n]) => wanted(n));
  let next = 0;
  const lane = async () => {
    while (next < online.length) {
      const i = next++;
      const [name, fn] = online[i];
      const T = { port: 8800 + i, relay: null, pages: [], start(opts = {}) { this.relay = startRelay({ port: this.port, ...opts }); relays.push(this.relay); return this.relay; } };
      await run(name, fn, T);
      for (const p of T.pages) await Promise.race([p.close().catch(() => {}), sleep(5000)]);
      await T.relay?.close();
    }
  };
  await Promise.all([
    (async () => { for (const [name, fn] of Object.entries(steps)) if (wanted(name)) await run(name, fn); })(),
    lane(),
  ]);
} finally {
  for (const c of contexts) await c.close().catch(() => {});
  for (const r of relays) await r.close().catch(() => {});
  await browser.close();
  server.kill();
}
if (problems.length) { log('PROBLEMS:'); for (const p of [...new Set(problems)].slice(0, 20)) log(p); }
process.exit(failed || problems.length ? 1 : 0);
