import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { openTab } from './tabs.mjs';

const args = process.argv.slice(2);
const user = args[0] || 'TomatoSpaghetto';
const only = args.slice(1);
fs.mkdirSync('out', { recursive: true });
const PORT = 8781;
const server = spawn(process.execPath, ['serve.mjs', '--local', '--port', String(PORT)], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(400);
const cache = new Map();
async function nodeFetch(url) {
  if (!cache.has(url)) {
    const r = await fetch(url, { headers: { 'User-Agent': 'Retrograde chess app tests', Accept: 'application/json' } });
    cache.set(url, { status: r.status, body: await r.text() });
  }
  return cache.get(url);
}
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
const current = {};

async function newPage(name, { intercept = null } = {}) {
  const bctx = await browser.createBrowserContext();
  const page = await bctx.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  const problems = [];
  current[name] = { page, problems };
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(`[console.${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400 && !/favicon/.test(r.url())) problems.push(`[http ${r.status()}] ${r.url()}`); });
  const net = { on: !!intercept };
  if (intercept) {
    await page.setRequestInterception(true);
    page.on('request', async (req) => {
      if (!net.on) return;
      try { if (!(await intercept(req))) req.continue(); } catch { req.abort().catch(() => {}); }
    });
  }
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
  const move = (u) => page.evaluate((u) => { const b = window.__retro.board; if (!b.movable) return false; b.movable.onMove(u); return true; }, u);
  const text = (sel) => page.$eval(sel, (e) => e.textContent.trim()).catch(() => '');
  const stop = async () => { net.on = false; await page.setRequestInterception(false); };
  const tap = async (sel) => {
    for (let i = 0; ; i++) {
      try { return await page.click(sel); } catch (e) {
        if (i >= 6 || !/detached|not clickable|No node found/i.test(e.message)) throw e;
        await sleep(150);
      }
    }
  };
  return { page, problems, log, waitFor, open, move, text, stop, tap };
}
const chesscom = async (req) => {
  if (!req.url().startsWith('https://api.chess.com/')) return false;
  const r = await nodeFetch(req.url());
  req.respond({ status: r.status, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: r.body });
  return true;
};

async function play() {
  const P = await newPage('play');
  const { page, log, waitFor, open, move, text } = P;
  await open('#setup');
  await page.click('[data-sub="edit"]');
  await page.$eval('#fenInput', (e, v) => { e.value = v; e.dispatchEvent(new Event('change')); }, 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3');
  await page.click('[data-goto="play"]');
  await page.click('#coachOn');
  await page.click('#threatOn');
  await waitFor(() => page.evaluate(() => !!window.__retro.board.movable), 10000, 'board ready');
  await move('f3e5');
  await waitFor(async () => /Are you sure/.test(await text('#coachBox')), 60000, 'coach warning');
  const warn = (await text('#coachBox')).replace(/\s+/g, ' ');
  log('coach:', warn.slice(0, 400));
  if (!/is a blunder/.test(warn) || !/How Black makes the most of it/.test(warn) || !/Better was/.test(warn)) throw new Error('the coach warning should name the blunder and show both lines: ' + warn.slice(0, 300));
  await page.click('#coachBox .rv-chip');
  await waitFor(async () => /^Line: 3… Nxe5/.test(await text('#status')), 5000, 'coach line on the board');
  await page.keyboard.press('ArrowRight');
  await waitFor(async () => /^Line: 3… Nxe5 4\./.test(await text('#status')), 5000, 'stepping the coach line');
  await page.click('[data-coach="unpeek"]');
  await sleep(300);
  await page.screenshot({ path: 'out/u1-coach.png' });
  await page.click('[data-coach="back"]');
  const fen = await page.evaluate(() => { const g = window.__retro.S.game; return g.ply ? g.moves[g.ply - 1].fen : g.start; });
  if (!fen.startsWith('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2')) throw new Error('take back did not restore the position: ' + fen);
  await move('f1c4');
  await waitFor(async () => /Bc4 is (the best move|excellent|good|a book move|a great move)/.test(await text('#coachBox')), 60000, 'coach verdict');
  log('coach after Bc4:', (await text('#coachBox')).replace(/\s+/g, ' ').slice(0, 300));
  await waitFor(() => page.evaluate(() => window.__retro.S.game.ply >= 2 && !window.__retro.S.thinking), 30000, 'bot reply');
  await waitFor(async () => /Black's move/i.test(await text('#coachBox')) && /Your move/i.test(await text('#coachBox')), 60000, 'coach on the reply');
  log('coach after the reply:', (await text('#coachBox')).replace(/\s+/g, ' ').slice(0, 400));
  await waitFor(async () => !!(await page.$('[data-coach="nudge"]')), 60000, 'coach buttons');
  await page.click('[data-coach="reveal"]');
  await waitFor(() => page.evaluate(() => /Best: /.test(document.querySelector('#coachBox').textContent) && !!document.querySelector('#coachBox .co-now .rv-chip')), 60000, 'the best lines');
  const best = (await text('#coachBox')).replace(/\s+/g, ' ');
  const names = [...best.matchAll(/(Best|Second best|Third best): (\S+ \S+)/g)].map((m) => m[2]);
  log('best lines:', names.join(', '));
  if (names.length < 2 || new Set(names).size !== names.length) throw new Error('the best lines should be different moves: ' + names.join(', '));
  await page.evaluate(() => [...document.querySelectorAll('#coachBox .co-now .rv-chip')][0].click());
  await waitFor(async () => /^Line: \d+\./.test(await text('#status')), 5000, 'a best line on the board');
  await page.keyboard.press('ArrowRight');
  await waitFor(async () => /^Line: \d+\. \S+ \d+…/.test(await text('#status')) || /^Line: \d+\. \S+ \S+/.test(await text('#status')), 5000, 'stepping a best line');
  await page.click('[data-coach="unpeek"]').catch(() => {});
  await page.click('[data-coach="reveal"]');
  await page.click('[data-coach="nudge"]');
  const marked = await page.$$eval('.sq.hint', (x) => x.map((e) => e.dataset.sq));
  log('Which piece? marks', marked.join(' '));
  if (marked.length !== 1) throw new Error('Which piece? should mark exactly one square');
  await page.click('[data-coach="nudge"]');
  await waitFor(async () => (await text('#threatNote')).length > 0 && !/Looking/.test(await text('#threatNote')), 30000, 'threat note');
  log('threats:', await text('#threatNote'));
  log('opening line in Play:', await text('#playOpening'));
  if (!/Italian Game|King's Pawn Game/.test(await text('#playOpening'))) throw new Error('Play should name the opening: ' + await text('#playOpening'));
  await page.evaluate(() => { if (document.querySelector('#coachOn').checked) document.querySelector('#coachOn').click(); });
  await page.click('[data-opp="maia"]');
  await page.select('#maiaElo', '1100');
  await page.click('#tab-setup');
  await page.click('[data-sub="edit"]');
  await page.click('#startPos');
  await page.click('[data-goto="play"]');
  await waitFor(() => page.evaluate(() => !!window.__retro.board.movable && window.__retro.S.game.ply === 0), 10000, 'board for Maia');
  const tm = Date.now();
  await move('e2e4');
  await waitFor(() => page.evaluate(() => window.__retro.S.game.ply === 2), 40000, 'Maia reply');
  const reply = await page.evaluate(() => window.__retro.S.game.moves[1].s);
  log(`Maia 1100 answered 1.e4 with ${reply} in ${((Date.now() - tm) / 1000).toFixed(1)}s (download included)`);
  await move('g1f3');
  await waitFor(() => page.evaluate(() => window.__retro.S.game.ply === 4), 20000, 'Maia second reply');
  log('then:', await page.evaluate(() => window.__retro.S.game.moves.map((m) => m.s).join(' ')));
  return P;
}

async function explain() {
  const P = await newPage('explain');
  const { page, log, waitFor, open, text, tap } = P;
  await open('#setup');
  await page.click('[data-sub="moves"]');
  await page.type('#movesText', '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#');
  await page.click('#loadMoves');
  await openTab(page, 'review');
  await page.click('[data-depth="quick"]');
  await page.click('#reviewRun');
  await waitFor(() => page.evaluate(() => !!window.__retro.review.state.result), 120000, 'review');
  const why = await page.evaluate(() => window.__retro.review.state.result.per.filter((p) => p.tag).map((p) => `${p.san}: ${p.kind} · ${p.why?.motif} · ${p.why?.text}`));
  log(why.join(' | '));
  if (!why.some((w) => /Nf6: blunder · allows-mate/.test(w))) throw new Error('Nf6?? was not called a blunder that allows mate');
  const coach = await text('.rv-coach');
  log('coach:', coach);
  if (!coach) throw new Error('the report has no coach line');
  const rows = await page.$$eval('.rv-classes tbody tr', (trs) => trs.map((tr) => `${tr.cells[0].textContent.trim()} ${tr.querySelector('.rv-kname').lastChild.textContent.trim()} ${tr.cells[2].textContent.trim()}`));
  log('table:', rows.join(' / '));
  if (rows.length !== 11 || rows[0] !== '0 Brilliant 0' || rows[10] !== '0 Blunder 1') throw new Error('the move-type table looks wrong: ' + rows.join(' / '));
  const summary = await text('.rv-open-note');
  const won = await text('.field-note.rv-mate');
  log('summary:', summary, '|', won);
  if (!/C20 · King's Pawn Game/.test(summary) || !/White won with the Scholar's mate \(4\. Qxf7#\)/.test(won)) throw new Error('the report should name the opening and the mate');
  await tap('[data-rv-jump="blunder|b"]');
  const card = await text('.rv-now');
  log('card:', card.replace(/\s+/g, ' ').slice(0, 220));
  if (!/3… Nf6 is a blunder/.test(card) || !/the Scholar's mate in 1: Qxf7#/.test(card)) throw new Error('Nf6?? should be explained as a blunder allowing the Scholar\'s mate: ' + card);
  const lines = await page.$$eval('.rv-now .rv-line', (x) => x.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  log('lines on the blunder card:', lines.map((l) => l.slice(0, 90)).join(' || '));
  if (lines.length < 2 || !/Better was/.test(card) || !/How White makes the most of it/.test(card)) throw new Error('the blunder card should show the refutation and the better line');
  await tap('.rv-now .rv-chip');
  await waitFor(async () => /^Line: /.test(await text('#status')), 5000, 'line on the board');
  await page.keyboard.press('ArrowRight');
  const stepped = await text('#status');
  if (!/^Line: .+ .+/.test(stepped)) throw new Error('stepping a line: ' + stepped);
  await tap('[data-rv="unexplore"]');
  await page.evaluate(() => { const d = document.querySelector('.rv-deep'); if (!d.open) d.open = true; });
  await waitFor(async () => (await page.$$('.rv-deep .rv-line')).length >= 2, 60000, "Stockfish's top lines");
  if (!(await page.$('.board .badge-icon'))) throw new Error('the board should show the move\'s icon');
  await tap('#rvMoves [data-ply="3"]');
  const opening = await text('.rv-now');
  log('card at 2. Qh5:', opening.replace(/\s+/g, ' ').slice(0, 160));
  if (!/C20 · King's Pawn Game/.test(opening)) throw new Error('no opening name at 2. Qh5: ' + opening);
  await tap('#rvMoves [data-ply="7"]');
  const mate = await text('.rv-now .rv-mate');
  log('mate card:', mate);
  if (!/^Scholar's mate\./.test(mate)) throw new Error('the final move should be named the Scholar\'s mate: ' + mate);
  await tap('#rvMoves [data-ply="6"]');
  await tap('[data-rv-threat]');
  await waitFor(async () => { const t = await text('.rv-threat-line'); return t && !/Looking/.test(t); }, 30000, 'threat line');
  log('review threat line:', await text('.rv-threat-line'));
  await sleep(300);
  await page.screenshot({ path: 'out/u2-explain.png' });
  return P;
}

async function drills() {
  const P = await newPage('drills');
  const { page, log, waitFor, open, move, text } = P;
  await open('#lessons');
  const st = () => page.evaluate(() => { const D = window.__retro.drills?.state; return D ? { loading: D.loading, error: D.error, item: !!D.item } : null; });
  const ready = async (what) => {
    await waitFor(async () => { const s = await st(); return s && !s.loading && (s.item || s.error); }, 60000, what);
    const s = await st();
    if (s.error) throw new Error(`${what}: ${s.error}`);
  };
  const D = () => page.evaluate(() => window.__retro.drills.state.item);
  const openDrill = async (id) => {
    await page.evaluate(() => { const b = document.querySelector('[data-ls="list"]'); if (b) b.click(); });
    await page.click(`[data-drill="${id}"]`);
    await ready(id);
  };
  await openDrill('blunder');
  await page.click('[data-dr="pick"][data-v="A"]');
  log('blunder check:', await text('#lessonBox .pz-say'));
  await sleep(400);
  await page.screenshot({ path: 'out/u3-blunder.png' });
  await openDrill('threat');
  const th = await D();
  await move(th.t.u);
  await waitFor(async () => (await D())?.answered, 20000, 'threat answer');
  log('threat:', await text('#lessonBox .pz-say'));
  await openDrill('mistake');
  const mk = await D();
  await page.click(`#lessonBox [data-dr="ply"][data-v="${mk.bad + 1}"]`);
  await page.click('[data-dr="answer"]');
  await waitFor(async () => (await D())?.answered === 'done', 20000, 'mistake answer');
  log('find the mistake:', await text('#lessonBox .pz-say'));
  await openDrill('rank');
  const rk = await D();
  const order = rk.cands.map((c, i) => [c.best, i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  for (const i of order) await page.click(`[data-dr="rankpick"][data-v="${i}"]`);
  log('rank:', await text('#lessonBox .pz-say'));
  await sleep(300);
  await page.screenshot({ path: 'out/u4-rank.png' });
  await openDrill('blind');
  const bl = await D();
  const san = await page.evaluate((it) => window.__retro.W && JSON.parse(window.__retro.W.replay_line(it.final, JSON.stringify([it.p.moves[1]]))).moves[0].s, bl);
  await page.type('#blindAns', san);
  await page.click('[data-dr="blindcheck"]');
  await waitFor(async () => (await D())?.answered, 5000, 'blind answer');
  log('blindfold:', await text('#lessonBox .pz-say'));
  await openDrill('guess');
  for (let k = 0; k < 2; k++) {
    const g = await D();
    await waitFor(() => page.evaluate(() => !!window.__retro.board.movable), 15000, 'guess board');
    await move(g.moves[g.at].u);
    await waitFor(async () => { const x = await D(); return x.guesses === k + 1 && !x.busy; }, 30000, 'guess scored');
  }
  log('guess the move:', (await D()).points, 'points ·', await text('#lessonBox .msg'));
  await openDrill('vision');
  for (let k = 0; k < 3; k++) {
    const target = (await D()).target;
    await page.evaluate((sq) => window.__retro.board.onSquareClick(sq), target);
  }
  log('board vision: found', (await D()).found);
  await openDrill('retro');
  const rp = await D();
  log(`retro: reach the position in ${rp.n} plies (${rp.count} way${rp.count === 1 ? '' : 's'})`);
  for (const u of rp.sol) await move(u);
  await waitFor(async () => (await D())?.solved, 5000, 'retro solved');
  log('retro:', await text('#lessonBox .pz-say'));
  await sleep(300);
  await page.screenshot({ path: 'out/u5-retro.png' });
  return P;
}

async function modes() {
  const P = await newPage('modes');
  const { page, log, waitFor, open, move, text } = P;
  await open('#puzzles');
  const solve = async () => {
    await waitFor(() => page.evaluate(() => window.__retro.trainer.state.cur?.stage === 'user'), 40000, 'puzzle ready');
    for (let g = 0; g < 20; g++) {
      const s = await page.evaluate(() => { const c = window.__retro.trainer.state.cur; return c ? { done: c.done, stage: c.stage, u: c.p.moves[c.k] } : { done: true }; });
      if (s.done) return;
      if (s.stage === 'user') await move(s.u);
      await sleep(200);
      await waitFor(() => page.evaluate(() => { const c = window.__retro.trainer.state.cur; return !c || c.done || c.stage === 'user'; }), 10000, 'reply');
    }
  };
  await page.click('[data-mode="streak"]');
  await page.click('[data-pz="streak"]');
  for (let i = 0; i < 2; i++) {
    await solve();
    await waitFor(() => page.evaluate(() => !window.__retro.trainer.state.cur?.done), 15000, 'next streak puzzle');
  }
  await waitFor(() => page.evaluate(() => window.__retro.trainer.state.cur?.stage === 'user'), 40000, 'third puzzle');
  const wrong = await page.evaluate(() => { const c = window.__retro.trainer.state.cur; const inf = window.__retro.info(c.fen); return inf.legal.find((m) => m.u !== c.p.moves[c.k] && !m.s.includes('#')).u; });
  await move(wrong);
  await waitFor(async () => /Streak over/.test(await text('#pzSay')), 10000, 'streak over');
  log('streak:', await text('#pzSay'));
  await page.click('[data-mode="wood"]');
  await page.click('[data-wsize="50"]');
  await page.click('[data-pz="woodnew"]');
  for (let i = 0; i < 2; i++) {
    await solve();
    await waitFor(() => page.evaluate((n) => (window.__retro.trainer.state.wood?.cycles[0].done || 0) >= n, i + 1), 15000, 'cycle count');
    await waitFor(() => page.evaluate(() => !window.__retro.trainer.state.cur?.done), 15000, 'next cycle puzzle');
  }
  const w = await page.evaluate(() => { const W = window.__retro.trainer.state.wood; return { size: W.size, done: W.cycles[0].done, right: W.cycles[0].right }; });
  log('woodpecker:', JSON.stringify(w));
  if (w.size !== 50) throw new Error(`the Woodpecker set has ${w.size} puzzles, not 50`);
  await sleep(300);
  await page.screenshot({ path: 'out/u6-wood.png' });
  return P;
}

async function convert() {
  const P = await newPage('convert');
  const { page, log, waitFor, open, move, text } = P;
  await open('#lessons');
  await page.evaluate(() => {
    localStorage.setItem('retrograde.convert.v1', JSON.stringify([{ id: 'test|1|convert', kind: 'convert', fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', side: 'w', ply: 41, wb: 99, title: 'Test game', url: null, added: Date.now(), tries: 0, done: false }]));
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await page.click('[data-sub="convert"][data-v="convert"]');
  await waitFor(() => page.evaluate(() => !!window.__retro.board.movable), 10000, 'convert board');
  await move('d1d8');
  await waitFor(async () => /Converted/.test(await text('#lessonBox .pz-say')), 10000, 'converted');
  log('convert:', await text('#lessonBox .pz-say'));
  const slip = '7k/8/8/8/8/8/6Q1/6K1 w - - 0 1';
  await page.evaluate((fen) => {
    const card = (n, title) => ({ id: `test|${n}|convert`, kind: 'convert', fen, side: 'w', ply: 41, wb: 99, title, url: null, added: Date.now() + n, tries: 0, done: false });
    localStorage.setItem('retrograde.convert.v1', JSON.stringify([card(1, 'Game one'), card(2, 'Game two'), card(3, 'Game three')]));
  }, slip);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await page.click('[data-sub="convert"][data-v="convert"]');
  const title = async () => (await text('#lessonBox .field-note')).split(',')[0];
  const slipIt = async () => {
    await waitFor(() => page.evaluate(() => !!window.__retro.board.movable), 10000, 'convert board');
    await move('g2g7');
    await waitFor(async () => /slipped|draw/i.test(await text('#lessonBox .pz-say')), 15000, 'the slip');
  };
  const seen = [await title()];
  await slipIt();
  log('slip:', await text('#lessonBox .pz-say'));
  if (!(await page.$('[data-cv="undo"]'))) throw new Error('Take back should be offered after the win slips');
  await page.click('[data-cv="undo"]');
  await waitFor(() => page.evaluate(() => !!window.__retro.board.movable), 5000, 'the position back');
  const fen = await page.evaluate(() => window.__retro.board.map.get('g2'));
  if (fen !== 'Q') throw new Error('Take back should put the queen back on g2');
  for (let k = 0; k < 3; k++) {
    await slipIt();
    await page.click('[data-cv="next"]');
    await waitFor(async () => (await title()) !== seen[seen.length - 1], 5000, 'the next position');
    seen.push(await title());
  }
  log('next positions:', seen.join(' → '));
  if (seen.join('|') !== 'Game three|Game two|Game one|Game three') throw new Error('Next position should go through every position: ' + seen.join(' → '));
  return P;
}

async function openings() {
  const P = await newPage('openings', { intercept: chesscom });
  const { page, log, waitFor, open, move, text } = P;
  await open('#lessons');
  await page.click('[data-sub="openings"]');
  await page.$eval('#openUser', (e, v) => { e.value = v; }, user);
  await page.click('[data-op="load"]');
  await waitFor(() => page.evaluate(() => !!document.querySelector('#lessonBox table')), 60000, 'repertoire table');
  await P.stop();
  await waitFor(async () => !(await text('#lessonBox table')).includes('…'), 60000, 'masters notes');
  log('repertoire:', (await page.$$eval('#lessonBox tbody tr', (rs) => rs.slice(0, 4).map((r) => r.textContent.replace(/\s+/g, ' ').trim()))).join(' | '));
  await sleep(200);
  await page.screenshot({ path: 'out/u7-openings.png' });
  await page.click('[data-op="drill"]');
  for (let k = 0; k < 12; k++) {
    await waitFor(() => page.evaluate(() => { const d = window.__retro.openings?.state?.drill; return d && (d.state === 'user' || d.state === 'done'); }), 30000, 'drill turn');
    const d = await page.evaluate(() => { const d = window.__retro.openings.state.drill; return { state: d.state, u: d.expect?.[0]?.u }; });
    if (d.state === 'done') break;
    await move(d.u);
  }
  log('opening drill:', await text('#lessonBox .pz-say'));
  return P;
}

async function lichess() {
  let authUrl = null;
  const P = await newPage('lichess', {
    intercept: async (req) => {
      const u = req.url();
      if (req.method() === 'OPTIONS' && u.startsWith('https://lichess.org/')) { req.respond({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, DELETE' }, body: '' }); return true; }
      if (u.startsWith('https://lichess.org/oauth')) { authUrl = u; req.respond({ status: 200, contentType: 'text/html', body: '<p>stand-in lichess</p>' }); return true; }
      if (u === 'https://lichess.org/api/token' && req.method() === 'POST') { req.respond({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ token_type: 'Bearer', access_token: 'test-token', expires_in: 31536000 }) }); return true; }
      if (u === 'https://lichess.org/api/token' && req.method() === 'DELETE') { req.respond({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }); return true; }
      if (u === 'https://lichess.org/api/account') { req.respond({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ username: 'TestPlayer' }) }); return true; }
      if (u.startsWith('https://lichess.org/api/puzzle/dashboard/')) { req.respond({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ days: 30, themes: { fork: { theme: 'Fork', results: { nb: 12, firstWins: 5 } }, pin: { theme: 'Pin', results: { nb: 8, firstWins: 6 } } } }) }); return true; }
      return false;
    },
  });
  const { page, log, waitFor, open, text } = P;
  await open('#progress');
  await page.click('[data-lichess="in"]');
  await waitFor(() => !!authUrl, 10000, 'redirect to lichess');
  const q = new URL(authUrl).searchParams;
  log('sign-in request:', ['response_type', 'client_id', 'code_challenge_method', 'scope', 'redirect_uri'].map((k) => `${k}=${q.get(k)}`).join(' '));
  if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('state')) throw new Error('bad sign-in request');
  await page.goto(`http://localhost:${PORT}/?code=test-code&state=${encodeURIComponent(q.get('state'))}#progress`, { waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await waitFor(async () => /Signed in to lichess as TestPlayer/.test(await text('#progOut')), 15000, 'signed in');
  const url = await page.evaluate(() => location.href);
  if (url.includes('code=')) throw new Error('the address still holds the code: ' + url);
  await waitFor(async () => /Fork/.test(await text('#progOut')), 15000, 'dashboard');
  log('progress:', (await text('#progOut')).replace(/\s+/g, ' ').slice(0, 160));
  await openTab(page, 'trace');
  log('trace note:', await text('#lichessNote'));
  await openTab(page, 'progress');
  await page.click('[data-lichess="out"]');
  await waitFor(async () => /Sign in with lichess/.test(await text('#progOut')), 10000, 'signed out');
  log('signed out');
  return P;
}

async function reviewflow() {
  const P = await newPage('reviewflow');
  const { page, log, waitFor, open, move, text, tap } = P;
  await page.evaluateOnNewDocument(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); }, readText: async () => window.__clip || '' } });
  });
  await open('#setup');
  await page.click('[data-sub="moves"]');
  await page.type('#movesText', '1. d4 d5 2. c4 e6 3. Nc3 Nf6');
  await page.click('#loadMoves');
  await page.click('#copyLoadedMoves');
  await openTab(page, 'review');
  await page.click('[data-depth="quick"]');
  await page.click('#reviewRun');
  await waitFor(() => page.evaluate(() => window.__retro.review.state.result?.per.length === 6), 120000, 'first review');
  await page.click('#tab-setup');
  await page.click('[data-sub="edit"]');
  await page.click('#startPos');
  await page.click('[data-goto="play"]');
  await page.click('[data-opp="none"]');
  await waitFor(() => page.evaluate(() => !!window.__retro.board.movable && window.__retro.S.game.ply === 0), 10000, 'play board');
  for (const u of ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5']) { await move(u); await sleep(60); }
  await page.click('#copyMoves');
  await openTab(page, 'review');
  const what = await text('#reviewWhat');
  log('after playing, the review picks:', what);
  const sum = await text('#reviewSummary');
  if (!/From Play/.test(what) || !/3 moves/.test(sum)) throw new Error('the review should switch to the newer game from Play: ' + what + ' | ' + sum);
  if (!(await page.$('.rv-stale'))) throw new Error('the old review should be marked as being of an earlier game');
  await page.click('#reviewRun');
  await waitFor(() => page.evaluate(() => window.__retro.review.state.result?.per.length === 5), 120000, 'review of the Play game');
  const sans = await page.evaluate(() => window.__retro.review.state.result.per.map((p) => p.san).join(' '));
  if (sans !== 'e4 e5 Nf3 Nc6 Bb5') throw new Error('reviewed the wrong game: ' + sans);
  await tap('[data-rv="copy"]');
  await waitFor(() => page.evaluate(() => (window.__copied || []).length >= 3), 10000, 'the copy from Review');
  const copied = await page.evaluate(() => window.__copied);
  log('copied:', JSON.stringify(copied));
  if (copied[0] !== '1. d4 d5 2. c4 e6 3. Nc3 Nf6' || copied[1] !== '1. e4 e5 2. Nf3 Nc6 3. Bb5' || copied[2] !== copied[1]) throw new Error('copied moves look wrong');
  if (!(await page.$eval('#reviewSetup', (d) => d.open))) await page.click('#reviewSetup > summary');
  await page.click('[data-src="paste"]');
  await page.evaluate(() => { window.__clip = '1.\ne4\n0:59\ne5\n0:58\n2.\nf3\nc6\n3.\nb5\na6\n4.\na4\nf6\n5.\nO-O\ne7\n6.\ne1\nb5\n7.\nb3\nd6'; });
  await page.click('#reviewPasteClip');
  await waitFor(async () => /Read 14 moves/.test(await text('#reviewPasteNote')), 5000, 'paste note');
  const note = await text('#reviewPasteNote');
  log('paste note:', note);
  if (!/piece letters were missing/.test(note)) throw new Error('the paste note should say the piece letters were missing');
  await page.click('#reviewRun');
  await waitFor(() => page.evaluate(() => window.__retro.review.state.result?.per.length === 14), 120000, 'review of the pasted game');
  const pasted = await page.evaluate(() => window.__retro.review.state.result.per.slice(0, 13).map((p) => p.san).join(' '));
  if (pasted !== 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3') throw new Error('the pasted moves were read wrongly: ' + pasted);
  await tap('[data-rv="start"]');
  await page.click('#navNextKey');
  const at = await page.evaluate(() => window.__retro.review.state.ply);
  log('first key move after the book:', at, await text('.rv-now .rv-head'));
  await page.evaluate(() => document.querySelector('.rv-settings').open = true);
  await page.click('[data-icons="key"]');
  const icons = await page.$$eval('#rvMoves .cls-icon', (x) => x.length);
  await page.click('[data-icons="all"]');
  const all = await page.$$eval('#rvMoves .cls-icon', (x) => x.length);
  log(`move-list icons: ${icons} key, ${all} all`);
  if (all !== 14 || icons >= all) throw new Error('the move-list icon setting does nothing');
  await sleep(200);
  await page.screenshot({ path: 'out/u2-reviewflow.png' });
  return P;
}

async function select() {
  const P = await newPage('select');
  const { page, log, waitFor, open, text } = P;
  await open('#play');
  await page.evaluate(() => {
    for (const id of ['coachOn', 'linesOn']) { const c = document.getElementById(id); if (c.checked) c.click(); }
    for (const id of ['evalOn', 'arrowOn']) { const c = document.getElementById(id); if (!c.checked) c.click(); }
    const b = window.__retro.board;
    b.__redraws = 0;
    const set = b.setLegal.bind(b);
    b.setLegal = (m) => { b.__redraws++; return set(m); };
  });
  const state = () => page.evaluate(() => ({
    sel: [...document.querySelectorAll('.board .sq.sel')].map((e) => e.dataset.sq).join(),
    dests: [...document.querySelectorAll('.board .sq.dest,.board .sq.cap')].map((e) => e.dataset.sq).sort().join(),
    n: window.__retro.board.__redraws,
  }));
  const plies = () => page.evaluate(() => window.__retro.S.game.moves.length);
  const on = (sq) => page.evaluate((sq) => window.__retro.board.map.get(sq) || '', sq);
  const centre = (sq) => page.$eval(`.board .sq[data-sq="${sq}"]`, (el) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  const tapSq = async (sq) => { const [x, y] = await centre(sq); await page.mouse.click(x, y); };
  await tapSq('g1');
  const a = await state();
  if (a.sel !== 'g1' || a.dests !== 'f3,h3') throw new Error('tapping the knight should show its moves: ' + JSON.stringify(a));
  await page.evaluate(() => document.getElementById('threatOn').click());
  const t = Date.now();
  while (Date.now() - t < 6000 && (await state()).n - a.n < 3) await sleep(150);
  const b = await state();
  log(`after ${b.n - a.n} redraws while the engine works:`, JSON.stringify(b));
  if (b.n - a.n < 2) throw new Error('the board should have been redrawn while waiting');
  if (b.sel !== 'g1' || b.dests !== 'f3,h3') throw new Error('the selected piece and its moves should survive redraws: ' + JSON.stringify(b));
  await tapSq('f3');
  await waitFor(async () => (await on('f3')) === 'N', 5000, 'the knight on f3 after tapping');
  const c = await state();
  if (c.sel || c.dests) throw new Error('the selection should clear once the move is made: ' + JSON.stringify(c));
  await waitFor(async () => /Nf3/.test(await text('#playMoves')), 60000, 'Nf3 in the move list');
  await waitFor(async () => (await plies()) === 2 && (await page.evaluate(() => !!window.__retro.board.movable)), 90000, "the engine's reply");
  const [x1, y1] = await centre('e2'), [x2, y2] = await centre('e4');
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x1 + 12, y1 - 12, { steps: 3 });
  const mid = (await state()).n;
  await page.evaluate(() => document.getElementById('threatOn').click());
  await sleep(400);
  if ((await state()).n <= mid) throw new Error('the board should redraw while the piece is being dragged');
  await page.mouse.move(x2, y2, { steps: 6 });
  await page.mouse.up();
  await waitFor(async () => (await on('e4')) === 'P', 5000, 'the pawn on e4 after dragging across a redraw');
  await waitFor(async () => (await plies()) >= 3, 60000, 'e4 in the game');
  const direct = await page.evaluate(async () => {
    const b = window.__retro.board;
    await new Promise((r) => { const w = () => (b.movable ? r() : setTimeout(w, 100)); w(); });
    const from = [...b.movable.dests.keys()].find((sq) => b.movable.dests.get(sq).length && b.map.get(sq) && (b.map.get(sq) === b.map.get(sq).toUpperCase()) === (b.movable.color === 'w'));
    const r = b.root.getBoundingClientRect();
    const [x, y] = b.xy(from);
    const at = { clientX: r.left + (x + 0.5) * r.width / 8, clientY: r.top + (y + 0.5) * r.height / 8, button: 0, bubbles: true, pointerId: 1 };
    b.root.dispatchEvent(new PointerEvent('pointerdown', at));
    window.dispatchEvent(new PointerEvent('pointerup', at));
    const before = b.selected;
    const fen = window.__retro.S.game.fen || null;
    const same = new Map(b.map);
    const place = [...'87654321'].map((rank) => [...'abcdefgh'].map((f) => same.get(f + rank) || '1').join('')).join('/').replace(/1+/g, (m) => m.length);
    b.setFen(place, { lastMove: b.lastMove });
    b.setLegal({ ...b.movable });
    const kept = b.selected;
    const other = place.replace(/^([^/]*)/, (row) => row.split('').reverse().join(''));
    b.setFen(other === place ? '8/8/8/8/8/8/8/8' : other);
    const cleared = b.selected;
    b.setFen(place, { lastMove: b.lastMove });
    return { from, before, kept, cleared, fen };
  });
  log('setFen and setLegal with the same position:', JSON.stringify(direct));
  if (!direct.before || direct.kept !== direct.before || direct.cleared !== null) throw new Error('the board should keep a selection across redraws of the same position and drop it for a new one: ' + JSON.stringify(direct));
  await page.screenshot({ path: 'out/u2-select.png' });
  return P;
}

const steps = { play, explain, reviewflow, drills, modes, convert, openings, lichess, select };
const run = only.length ? only : Object.keys(steps);
let failed = 0;
await Promise.all(run.map(async (name) => {
  try {
    const P = await steps[name]();
    const probs = P.problems.filter((x) => !/favicon|stand-in/.test(x) && !/cdn\.jsdelivr\.net\/.*\.pb\.gz|status of 429/.test(x));
    const notes = P.problems.filter((x) => /status of 429|\[http 429\]/.test(x));
    if (notes.length) console.log(`  note (${name}): a rate-limited download fell back to the second address: ${notes.length} line(s)`);
    console.log(`${probs.length ? '✗' : '✓'} ${name}${probs.length ? ':\n  ' + probs.join('\n  ') : ''}`);
    if (probs.length) failed++;
  } catch (err) {
    failed++;
    const c = current[name];
    console.log(`✗ ${name}: ${err.message}${c?.problems?.length ? '\n  ' + c.problems.join('\n  ') : ''}`);
    if (c?.page) await c.page.screenshot({ path: `out/fail-training2-${name}.png` }).catch(() => {});
  }
}));
console.log(`done in ${secs()}`);
await browser.close();
server.kill();
process.exit(failed ? 1 : 0);
