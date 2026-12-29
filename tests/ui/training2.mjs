import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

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
  return { page, problems, log, waitFor, open, move, text, stop };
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
  await waitFor(async () => /Are you sure/.test(await text('#coachBox')), 30000, 'coach warning');
  log('coach:', (await text('#coachBox')).replace(/\s+/g, ' '));
  await sleep(300);
  await page.screenshot({ path: 'out/u1-coach.png' });
  await page.click('[data-coach="back"]');
  const fen = await page.evaluate(() => { const g = window.__retro.S.game; return g.ply ? g.moves[g.ply - 1].fen : g.start; });
  if (!fen.startsWith('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2')) throw new Error('take back did not restore the position: ' + fen);
  await move('f1c4');
  await waitFor(async () => /good move|is fine/.test(await text('#coachBox')), 30000, 'coach praise');
  log('coach after Bc4:', await text('#coachBox'));
  await waitFor(() => page.evaluate(() => window.__retro.S.game.ply >= 2 && !window.__retro.S.thinking), 30000, 'bot reply');
  await waitFor(async () => (await text('#threatNote')).length > 0 && !/Looking/.test(await text('#threatNote')), 30000, 'threat note');
  log('threats:', await text('#threatNote'));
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
  const { page, log, waitFor, open, text } = P;
  await open('#setup');
  await page.click('[data-sub="moves"]');
  await page.type('#movesText', '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#');
  await page.click('#loadMoves');
  await page.click('#tab-review');
  await page.click('[data-depth="quick"]');
  await page.click('#reviewRun');
  await waitFor(() => page.evaluate(() => !!window.__retro.review.state.result), 120000, 'review');
  const why = await page.evaluate(() => window.__retro.review.state.result.per.filter((p) => p.tag).map((p) => `${p.san}: ${p.why?.motif} · ${p.why?.text}`));
  log(why.join(' | '));
  if (!why.some((w) => /Nf6: allows-mate/.test(w))) throw new Error('Nf6?? was not explained as allowing mate');
  await page.click('#rvMoves [data-ply="6"]');
  const card = await text('.rv-now');
  log('card:', card.replace(/\s+/g, ' ').slice(0, 200));
  if (/Best was/.test(card) && !/Best was \w+, with 3… /.test(card)) throw new Error('the best line is numbered wrongly: ' + card);
  await page.click('#rvMoves [data-ply="6"]');
  await page.click('[data-rv-threat]');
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
      const s = await page.evaluate(() => { const c = window.__retro.trainer.state.cur; return { done: c.done, stage: c.stage, u: c.p.moves[c.k] }; });
      if (s.done) return;
      if (s.stage === 'user') await move(s.u);
      await sleep(200);
      await waitFor(() => page.evaluate(() => { const c = window.__retro.trainer.state.cur; return c.done || c.stage === 'user'; }), 10000, 'reply');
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
  await page.click('#tab-trace');
  log('trace note:', await text('#lichessNote'));
  await page.click('#tab-progress');
  await page.click('[data-lichess="out"]');
  await waitFor(async () => /Sign in with lichess/.test(await text('#progOut')), 10000, 'signed out');
  log('signed out');
  return P;
}

const steps = { play, explain, drills, modes, convert, openings, lichess };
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
