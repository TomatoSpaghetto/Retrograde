// Headless-Chrome smoke test. Usage: node smoke.mjs [scenario ...]
// One browser session runs every scenario; screenshots land in ./out.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:8765/';
const only = process.argv.slice(2);
fs.mkdirSync('out', { recursive: true });

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--window-size=1440,960'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 960 });
if (process.env.DARK) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
const problems = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(`[console.${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => problems.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);

async function clickSq(sq) {
  const el = await page.$(`.sq[data-sq="${sq}"]`);
  const b = await el.boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
}
async function dragSq(a, b) {
  const ea = await (await page.$(`.sq[data-sq="${a}"]`)).boundingBox();
  const eb = await (await page.$(`.sq[data-sq="${b}"]`)).boundingBox();
  await page.mouse.move(ea.x + ea.width / 2, ea.y + ea.height / 2);
  await page.mouse.down();
  await page.mouse.move(ea.x + ea.width / 2 + 10, ea.y + ea.height / 2 + 5, { steps: 2 });
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2, { steps: 6 });
  await page.mouse.up();
}
const text = (sel) => page.$eval(sel, (e) => e.textContent.trim());
const state = () => page.evaluate(() => {
  const S = window.__retro.S;
  return { tab: S.tab, setupFen: S.setupFen, game: S.game && { ply: S.game.ply, moves: S.game.moves.map((m) => m.s) }, thinking: S.thinking };
});
async function waitFor(fn, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return true; await sleep(100); }
  throw new Error('timeout waiting for ' + what);
}

const scenarios = {
  async setup() {
    await page.goto(BASE + '#setup', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.screenshot({ path: 'out/01-setup.png' });
    await page.click('[data-sub="moves"]');
    await page.type('#movesText', '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7');
    await page.click('#loadMoves');
    log('moves msg:', await text('#movesMsg'), '| status:', await text('#status'));
    await page.screenshot({ path: 'out/02-moves.png' });
    await page.click('[data-sub="edit"]');
    await page.click('#palette [data-tool="Q"]');
    await clickSq('d5');
    await dragSq('f6', 'h5');
    log('after edit:', (await state()).setupFen, '|', await text('#setupMsg'));
    await page.screenshot({ path: 'out/03-edit.png' });
    await page.click('#startPos');
  },
  async play() {
    await page.goto(BASE + '#setup', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.click('[data-sub="edit"]');
    await page.click('#startPos');
    await page.click('[data-goto="play"]');
    await clickSq('e2'); await clickSq('e4');
    await waitFor(async () => (await state()).game.ply >= 2, 15000, 'engine reply');
    log('after e4:', (await state()).game.moves.join(' '), '|', await text('#status'));
    await dragSq('g1', 'f3');
    await waitFor(async () => (await state()).game.ply >= 4, 15000, 'engine reply 2');
    await waitFor(() => page.$eval('#evalbar', (e) => !e.classList.contains('off')), 5000, 'eval bar');
    log('moves:', (await state()).game.moves.join(' '), '| eval bar:', await page.$eval('#evalbar', (e) => e.className + ' ' + e.textContent));
    await page.screenshot({ path: 'out/04-play.png' });
    await page.click('#hint');
    await waitFor(async () => (await text('#playMsg')).startsWith('Hint'), 10000, 'hint');
    log('hint:', await text('#playMsg'));
    await page.click('#takeback');
    log('after takeback ply:', (await state()).game.ply);
  },
  async promo() {
    await page.goto(BASE + '#setup', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.click('[data-sub="edit"]');
    await page.$eval('#fenInput', (e) => { e.value = '8/P6k/8/8/8/8/6K1/8 w - - 0 1'; e.dispatchEvent(new Event('change')); });
    await page.click('[data-oppx]').catch(() => {});
    await page.click('[data-goto="play"]');
    await page.click('[data-opp="none"]');
    await clickSq('a7'); await clickSq('a8');
    await page.waitForSelector('.promo-pick');
    await page.screenshot({ path: 'out/05-promo.png' });
    const picks = await page.$$('.promo-pick');
    const b = await picks[1].boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    log('after promo:', (await state()).game.moves.join(' '));
  },
  async trace() {
    await page.goto(BASE + '#setup', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.click('[data-sub="moves"]');
    await page.$eval('#movesText', (e) => { e.value = ''; });
    await page.type('#movesText', process.env.TRACE_MOVES || '1. e4 e5 2. Ke2 Ke7 3. Ke1 Ke8');
    await page.click('#loadMoves');
    await page.click('[data-goto="trace"]');
    await page.select('#traceTime', process.env.TRACE_TIME || '10000');
    const t = Date.now();
    await page.click('#traceRun');
    await waitFor(async () => (await page.evaluate(() => window.__retro.S.results.trace?.status)) !== 'checking' &&
      !['searching'].includes(await page.evaluate(() => window.__retro.S.results.trace?.status)), 200000, 'trace done');
    log('trace finished in', ((Date.now() - t) / 1000).toFixed(1), 's');
    await waitFor(async () => page.evaluate(() => (window.__retro.S.results.trace?.games || []).every((g) => g.grade)), 120000, 'grading');
    const sum = await page.evaluate(() => {
      const r = window.__retro.S.results.trace;
      return { status: r.status, reach: r.reach, games: r.games.length, kinds: r.games.map((g) => [...g.kinds].join('+') + ':' + g.plies + ':' + Math.round(g.grade?.accuracy ?? -1)),
        short: r.reports.shortest && { plies: r.reports.shortest.shortest_plies, proven: r.reports.shortest.proven_shortest, count: r.reports.shortest.shortest_game_count, plans: r.reports.shortest.plan_count, msg: r.reports.shortest.message },
        real: r.reports.realistic && { msg: r.reports.realistic.message, n: r.reports.realistic.solutions?.length } };
    });
    log('trace summary:', JSON.stringify(sum));
    if (process.env.SHOW_GAMES) log(await page.evaluate(() => window.__retro.S.results.trace.games.filter((g) => g.kinds.has('guided') || g.kinds.has('yours')).map((g) => [...g.kinds].join('+') + ' ' + Math.round(g.grade.accuracy) + '%: ' + g.san.map((s, i) => s + (g.grade.per[i].tag ? '(' + g.grade.per[i].tag[0] + Math.round(g.grade.per[i].drop) + ')' : '')).join(' ')).join('\n')));
    await page.screenshot({ path: 'out/06-trace.png' });
    const rb = await page.$('#traceOut [data-act="replay"]');
    if (rb) { await rb.click(); await page.click('#navFirst'); await page.click('#navNext'); await page.click('#navNext'); log('replay status:', await text('#status')); }
    await page.screenshot({ path: 'out/07-replay.png' });
  },
  async impossible() {
    await page.goto(BASE + '#setup', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.click('[data-sub="edit"]');
    await page.$eval('#fenInput', (e) => { e.value = 'rnbqkbnr/pppppppp/8/8/8/2P5/PPPPPPPP/RNBQKBNR w KQkq - 0 1'; e.dispatchEvent(new Event('change')); });
    await page.click('[data-goto="trace"]');
    await page.click('#traceRun');
    await waitFor(async () => ['impossible', 'done', 'error'].includes(await page.evaluate(() => window.__retro.S.results.trace?.status)), 30000, 'verdict');
    log('verdict:', await page.$eval('#traceOut .verdict', (e) => e.innerText.replace(/\n+/g, ' | ')));
    await page.screenshot({ path: 'out/08-impossible.png' });
  },
  async shot() {
    const dir = process.env.SHOT_DIR || '../../crates/vision/testdata/screens_heldout';
    const gt = fs.readFileSync(dir + '/gt.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const n = +(process.env.SHOT_N || 12);
    let exact = 0, squares = 0, total = 0, stmOk = 0, stmN = 0;
    await page.goto(BASE + '#setup', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    for (const rec of gt.slice(0, n)) {
      await page.evaluate((src) => {
        document.querySelector('[data-sub="shot"]').click();
        if (!document.getElementById('shot').hidden) document.getElementById('clearShot').click();
        document.querySelector(`[data-src="${src}"]`).click();
        window.__retro.S.shot = null;
      }, rec.source === 'photo' ? 'photo' : 'screenshot');
      const input = await page.$('#file');
      await input.uploadFile(dir + '/' + rec.file);
      await waitFor(async () => page.evaluate(() => !!window.__retro.S.shot?.quad && !document.getElementById('shotHint').textContent.startsWith('Looking')), 15000, 'detect');
      if (rec.source === 'photo') await page.evaluate((q) => { window.__retro.S.shot.quad = { corners: q }; }, rec.quad);
      await page.evaluate(() => document.getElementById('readBoard').click());
      await waitFor(async () => (await text('#shotHint')).startsWith('Read.') || !(await text('#shotHint')).startsWith('Reading'), 20000, 'read');
      const got = await page.evaluate(() => ({ fen: window.__retro.S.setupFen, hint: document.getElementById('shotHint').textContent, rd: window.__retro.S.reading }));
      const gp = got.fen.split(' ')[0];
      const expand = (p) => p.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(+d))).join('');
      const a = expand(gp), b = expand(rec.placement);
      let ok = 0; for (let i = 0; i < 64; i++) if (a[i] === b[i]) ok++;
      squares += ok; total += 64; if (ok === 64) exact++;
      if (rec.stm_hint) { stmN++; if (got.fen.split(' ')[1] === rec.stm_hint) stmOk++; }
      if (ok < 64) log(`  ${rec.file} (${rec.set}/${rec.theme}/${rec.kind}): ${ok}/64 · ${got.hint}`);
    }
    log(`shot: ${exact}/${n} exact boards, ${(100 * squares / total).toFixed(1)}% squares, side-to-move hint ${stmOk}/${stmN}`);
    await page.screenshot({ path: 'out/10-shot.png' });
  },
  async path() {
    await page.goto(BASE + '#setup', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.evaluate(() => { const S = window.__retro.S; S.A = null; S.B = null; });
    await page.click('[data-sub="moves"]');
    await page.$eval('#movesText', (e) => { e.value = '1. e4 e5 2. Nf3 Nc6'; });
    await page.click('#loadMoves');
    await page.click('[data-goto="path"]');
    await page.click('[data-tab="setup"]');
    await page.$eval('#movesText', (e, v) => { e.value = v; }, process.env.PATH_B || '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O');
    await page.click('#loadMoves');
    await page.click('[data-goto="path"]');
    await page.select('#pathTime', '10000');
    await page.click('#pathRun');
    await waitFor(async () => ['done', 'impossible', 'error', 'stopped'].includes(await page.evaluate(() => window.__retro.S.results.path?.status)), 200000, 'path done');
    await waitFor(async () => page.evaluate(() => (window.__retro.S.results.path?.games || []).every((g) => g.grade)), 120000, 'grading');
    const sum = await page.evaluate(() => { const r = window.__retro.S.results.path; return { status: r.status, games: r.games.map((g) => [...g.kinds].join('+') + ':' + g.plies + ':' + Math.round(g.grade?.accuracy ?? -1)), first: r.games[0]?.san.join(' ') }; });
    log('path summary:', JSON.stringify(sum));
    await page.screenshot({ path: 'out/09-path.png' });
    const panel = await page.$('.panel');
    await panel.screenshot({ path: 'out/09-path-panel.png' });
  },
};

for (const [name, fn] of Object.entries(scenarios)) {
  if (only.length && !only.includes(name)) continue;
  try { log('▶', name); await fn(); log('✓', name); }
  catch (e) { log('✗', name, e.message); await page.screenshot({ path: `out/fail-${name}.png` }); }
}
console.log(problems.length ? 'PROBLEMS:\n' + [...new Set(problems)].join('\n') : 'No console errors.');
await browser.close();
