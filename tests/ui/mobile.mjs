import puppeteer, { KnownDevices } from 'puppeteer-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const only = process.argv.slice(2);
fs.mkdirSync('out', { recursive: true });
const servers = [
  spawn(process.execPath, ['serve.mjs', '--local', '--port', '8794'], { stdio: 'ignore' }),
  spawn(process.execPath, ['serve.mjs', '--local', '--isolate', '--port', '8795'], { stdio: 'ignore' }),
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(600);

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome', headless: true, protocolTimeout: 300000,
  args: ['--no-sandbox', '--disable-gpu'],
});
const T0 = Date.now();
const log = (name, ...a) => console.log(`[${name} ${((Date.now() - T0) / 1000).toFixed(0)}s]`, ...a);

const GAMES = {
  a: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5',
  b: '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6 8. cxd5 exd5 9. Bd3 Bb7 10. O-O Nbd7',
  c: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O Nbd7',
};

function faults(cfg) {
  const F = (window.__faults = { cfg, live: new Map(), peak: 0, oom: 0, made: [], toasts: [], hangs: 0, kills: 0, net: 0 });
  const costOf = (u) => (/stockfish-19\.js/.test(u) ? 450 : /stockfish-19-single\.js/.test(u) ? 380 : /stockfish-19-lite/.test(u) ? 90 : 0);
  const used = () => [...F.live.values()].reduce((a, b) => a + b, 0);
  const Real = window.Worker;
  const dud = () => { const f = new EventTarget(); f.postMessage = () => {}; f.terminate = () => {}; return f; };
  window.Worker = function (url, opts) {
    const u = String(url);
    const cost = costOf(u);
    if (!cost) return new Real(url, opts);
    F.made.push(u.split('/').pop().split('#')[0]);
    if (cfg.cap && used() + cost > cfg.cap) {
      F.oom++;
      const f = dud();
      setTimeout(() => f.onerror?.(new ErrorEvent('error', { message: 'Uncaught RangeError: WebAssembly.Memory(): could not allocate memory' })), 30);
      return f;
    }
    if (F.hangs < (cfg.hangBoots || 0)) { F.hangs++; return dud(); }
    const w = new Real(url, opts);
    F.live.set(w, cost);
    F.peak = Math.max(F.peak, used());
    const end = w.terminate.bind(w);
    w.terminate = () => { F.live.delete(w); end(); };
    if (cfg.killAfter) {
      let handler = null, best = 0, dead = false;
      Object.defineProperty(w, 'onmessage', { configurable: true, get: () => handler, set: (fn) => { handler = fn; } });
      w.addEventListener('message', (e) => {
        if (dead) return;
        if (typeof e.data === 'string' && e.data.startsWith('bestmove') && ++best >= cfg.killAfter && F.kills < (cfg.kills || 1)) {
          dead = true;
          F.kills++;
          F.live.delete(w);
          end();
          return;
        }
        handler?.call(w, e);
      });
    }
    return w;
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (cfg.stallBook && /book\/(masters|openings)\.json/.test(url)) {
      return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError'))));
    }
    const plan = cfg.netFaults || [];
    if (/stockfish-19(-single)?\.wasm/.test(url) && (init.method || 'GET') === 'GET' && F.net < plan.length) {
      const kind = plan[F.net++];
      if (kind === 'fail') throw new TypeError('Failed to fetch');
      const res = await realFetch(input, init);
      const reader = res.body.getReader();
      let sent = 0;
      const body = new ReadableStream({
        async pull(c) {
          if (sent > 4e6) {
            await new Promise((r) => init.signal?.addEventListener('abort', r));
            reader.cancel().catch(() => {});
            c.error(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          const { done, value } = await reader.read();
          if (done) { c.close(); return; }
          sent += value.byteLength;
          c.enqueue(value);
        },
      });
      return new Response(body, { status: res.status, headers: res.headers });
    }
    return realFetch(input, init);
  };
  new MutationObserver(() => {
    const t = document.getElementById('toast');
    if (!t?.classList.contains('show')) return;
    const s = t.firstChild?.textContent || t.textContent;
    if (s && F.toasts[F.toasts.length - 1] !== s) F.toasts.push(s);
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
}

async function phone(port, cfg, settings) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.emulate(KnownDevices['iPhone 13']);
  await page.evaluateOnNewDocument(faults, cfg);
  await page.evaluateOnNewDocument((s) => {
    try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('retrograde.engine.v1', JSON.stringify(s)); sessionStorage.setItem('seeded', '1'); } } catch {}
  }, settings);
  const problems = [];
  page.on('pageerror', (e) => problems.push('[pageerror] ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) problems.push('[console.error] ' + m.text()); });
  await page.goto(`http://localhost:${port}/#review`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__retro?.review, { timeout: 30000 });
  return { context, page, problems };
}

const faultState = (page) => page.evaluate(() => {
  const F = window.__faults;
  return { oom: F.oom, peak: F.peak, live: [...F.live.values()].reduce((a, b) => a + b, 0), made: F.made.join(' '), toasts: F.toasts, hangs: F.hangs, kills: F.kills, net: F.net };
});

async function review(page, moves, { depth = 'quick', ms = 180000, during = null } = {}) {
  await page.evaluate(() => document.getElementById('tab-review').click());
  await page.evaluate((moves, depth) => {
    document.querySelector('#reviewSetup [data-src="paste"]').click();
    const t = document.getElementById('reviewPasteText');
    t.value = moves;
    t.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector(`[data-depth="${depth}"]`).click();
  }, moves, depth);
  await page.waitForFunction((moves) => window.__retro.review.state.paste?.text === moves && window.__retro.review.state.paste.moves.length > 0, { timeout: 10000 }, moves);
  const t0 = Date.now();
  await page.evaluate(() => { document.getElementById('reviewRun').click(); window.__run = window.__retro.review.state.run; });
  await during?.();
  try {
    await page.waitForFunction(() => window.__run && window.__run.status !== 'running' && (window.__run.status !== 'done' || window.__retro.review.state.result?.game === window.__run.g), { timeout: ms, polling: 250 });
  } catch {
    const s = await page.evaluate(() => ({ status: window.__run?.status, done: window.__run?.done, total: window.__run?.total, text: document.getElementById('reviewOut').innerText.slice(0, 200) }));
    throw new Error(`the review didn't finish in ${ms / 1000} s: ${JSON.stringify(s)}`);
  }
  return page.evaluate((secs, moves) => {
    const run = window.__run, res = window.__retro.review.state.result;
    return { status: run.status, error: run.error || null, done: run.done, total: run.total, net: res?.net ?? run.net ?? null, note: res?.note || run.note || '', secs, same: run.g.pgn === moves, opening: res?.openings?.[res.openings.length - 1]?.name || '', out: document.getElementById('reviewOut').innerText.slice(0, 160) };
  }, Math.round((Date.now() - t0) / 1000), moves);
}

const scenarios = {
  async memory() {
    const { page, problems } = await phone(8795, { cap: 800 }, { net: 'full', searchNet: 'full', threads: 1, hash: 64 });
    await page.evaluate(() => document.getElementById('tab-play').click());
    await page.waitForFunction(() => !!window.__retro.board?.movable, { timeout: 60000 });
    await page.evaluate(() => window.__retro.board.movable.onMove('e2e4'));
    await page.waitForFunction(() => window.__retro.S.game.moves.length >= 2 && !!window.__retro.board.movable, { timeout: 180000, polling: 250 });
    await sleep(2500);
    log('memory', 'after a move in Play:', JSON.stringify(await faultState(page)));
    for (const [i, g] of ['a', 'b', 'c'].entries()) {
      const r = await review(page, GAMES[g]);
      log('memory', `review ${i + 1}:`, JSON.stringify(r), JSON.stringify(await faultState(page)));
      if (r.status !== 'done') throw new Error(`review ${i + 1} ended as ${r.status}: ${r.error || r.out}`);
      if (!r.same) throw new Error(`review ${i + 1} reviewed the wrong game`);
      if (r.net !== 'full') throw new Error(`review ${i + 1} should have used the full network, not ${r.net}`);
      if (i === 0) {
        await page.evaluate(() => { document.querySelector('[data-view="moves"]')?.click(); });
        await page.waitForSelector('details.rv-deep', { timeout: 10000 });
        await page.evaluate(() => { const d = document.querySelector('details.rv-deep'); d.open = true; });
        await page.waitForFunction(() => /\d\.|couldn't/.test(document.querySelector('details.rv-deep')?.innerText || '') && !/looking at/.test(document.querySelector('details.rv-deep')?.innerText || ''), { timeout: 120000, polling: 250 });
        log('memory', 'top lines:', (await page.$eval('details.rv-deep', (d) => d.innerText.replace(/\s+/g, ' ').slice(0, 120))), JSON.stringify(await faultState(page)));
        await page.evaluate(() => document.getElementById('tab-play').click());
        await page.waitForFunction(() => !!window.__retro.board?.movable, { timeout: 60000 });
        await page.evaluate(() => window.__retro.board.movable.onMove('g1f3'));
        await page.waitForFunction(() => window.__retro.S.game.moves.length >= 4 && !!window.__retro.board.movable, { timeout: 180000, polling: 250 });
        log('memory', 'after another move in Play:', JSON.stringify(await faultState(page)));
      }
    }
    const F = await faultState(page);
    if (F.oom) throw new Error(`${F.oom} engine start(s) ran out of memory: ${F.made}`);
    if (F.toasts.some((t) => /couldn't load|lite one/i.test(t))) throw new Error('a toast said the full network failed: ' + F.toasts.join(' | '));
    if (problems.length) throw new Error(problems.slice(0, 3).join(' | '));
  },

  async many() {
    const { page, problems } = await phone(8795, { cap: 800 }, { net: 'full', searchNet: 'full', threads: 1 });
    const pgn = Object.values(GAMES).map((g, i) => `[Event "Casual"]\n[Site "Local"]\n[Date "2026.12.0${i + 1}"]\n[White "Phone-Tester"]\n[Black "Rival-${i + 1}"]\n[Result "1/2-1/2"]\n\n${g} 1/2-1/2\n`).join('\n');
    fs.writeFileSync('out/mobile-games.pgn', pgn);
    await page.evaluate(() => document.getElementById('tab-many').click());
    const input = await page.$('#manyFile');
    await input.uploadFile('out/mobile-games.pgn');
    await page.waitForFunction(() => !document.getElementById('manyPick').hidden, { timeout: 30000 });
    await page.select('#manyDepth', 'fast');
    await page.waitForFunction(() => !document.getElementById('manyGo').hidden && !document.getElementById('manyGo').disabled, { timeout: 60000 });
    const t0 = Date.now();
    await page.evaluate(() => document.getElementById('manyGo').click());
    await page.waitForFunction(() => /^Done|^Stopped/.test(document.getElementById('manyRun').textContent), { timeout: 240000, polling: 500 });
    const out = await page.evaluate(() => ({ text: document.getElementById('manyRun').textContent, last: window.__retro.many.state.last && { status: window.__retro.many.state.last.status, done: window.__retro.many.state.last.done, net: window.__retro.many.state.last.net } }));
    const F = await faultState(page);
    log('many', `${Math.round((Date.now() - t0) / 1000)} s:`, JSON.stringify(out), JSON.stringify(F));
    if (out.last?.status !== 'done' || out.last.done !== 3) throw new Error('the run should review all three games: ' + out.text);
    if (out.last.net !== 'full') throw new Error('the run should have used the full network, not ' + out.last.net);
    if (F.oom) throw new Error(`${F.oom} engine start(s) ran out of memory`);
    if (problems.length) throw new Error(problems.slice(0, 3).join(' | '));
  },

  async reach() {
    const { page, problems } = await phone(8794, {}, { net: 'lite', searchNet: 'lite' });
    const lastControl = () => page.evaluate(async () => {
      for (let i = 0; i < 20; i++) {
        window.scrollTo(0, document.documentElement.scrollHeight);
        await new Promise((r) => setTimeout(r, 150));
        if (scrollY >= document.documentElement.scrollHeight - innerHeight - 1) break;
      }
      const nav = document.querySelector('.tabs').getBoundingClientRect();
      const pane = document.querySelector('[data-pane]:not([hidden])');
      const all = [...pane.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden], .tabs, dialog');
      });
      const last = all.sort((a, b) => a.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom).pop();
      const r = last?.getBoundingClientRect();
      return { tab: pane.dataset.pane, what: last ? (last.id || last.textContent.trim().slice(0, 40) || last.tagName) : null, bottom: r ? Math.round(r.bottom) : null, navTop: Math.round(nav.top), scrolled: Math.round(scrollY), max: document.documentElement.scrollHeight - innerHeight };
    });
    const bad = [];
    for (const tab of ['setup', 'play', 'review', 'games', 'puzzles', 'lessons', 'many', 'progress', 'trace', 'path']) {
      await page.evaluate((t) => document.getElementById('tab-' + t).click(), tab);
      await sleep(500);
      const m = await lastControl();
      if (m.bottom != null && m.bottom > m.navTop - 4) bad.push(`${tab}: "${m.what}" ends at ${m.bottom}, the nav starts at ${m.navTop} (scrolled ${m.scrolled} of ${m.max})`);
    }
    const r = await review(page, '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nd4 4. Nxe5 Qg5 5. Nxf7 Qxg2 6. Rf1 Qxe4+ 7. Be2 Nf3# 0-1'.replace(/ 0-1$/, '').split(' ').slice(0, 30).join(' '), { depth: 'quick' }).catch((e) => ({ status: 'error', error: e.message }));
    if (r.status === 'done') {
      await page.evaluate(() => document.querySelector('#rvSide [data-side="w"]')?.click());
      await sleep(300);
      const m = await page.evaluate(async () => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        await new Promise((res) => setTimeout(res, 150));
        const b = document.querySelector('[data-rv="practice"]').getBoundingClientRect();
        return { bottom: Math.round(b.bottom), navTop: Math.round(document.querySelector('.tabs').getBoundingClientRect().top), text: document.querySelector('[data-rv="practice"]').textContent };
      });
      log('reach', 'practice button:', JSON.stringify(m));
      if (m.bottom > m.navTop - 4) bad.push(`review: "${m.text}" ends at ${m.bottom}, the nav starts at ${m.navTop}`);
      await page.addStyleTag({ content: '.tabs span{font-size:21px!important;line-height:1.35!important}.tabs .ti{width:34px!important;height:34px!important}' });
      await sleep(400);
      const big = await page.evaluate(async () => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        await new Promise((res) => setTimeout(res, 150));
        const b = document.querySelector('[data-rv="practice"]').getBoundingClientRect();
        const nav = document.querySelector('.tabs').getBoundingClientRect();
        return { bottom: Math.round(b.bottom), navTop: Math.round(nav.top), nav: Math.round(nav.height) };
      });
      log('reach', 'with large text:', JSON.stringify(big));
      if (big.bottom > big.navTop - 4) bad.push(`with large text the practice button ends at ${big.bottom}, under the ${big.nav}px nav at ${big.navTop}`);
    } else bad.push('the review for the practice check failed: ' + (r.error || r.status));
    if (bad.length) throw new Error(bad.join(' | '));
    if (problems.length) throw new Error(problems.slice(0, 3).join(' | '));
  },

  async download() {
    const { page, problems } = await phone(8794, { netFaults: ['stall', 'fail'] }, { net: 'lite', searchNet: 'full' });
    const r = await review(page, GAMES.a, { ms: 120000 });
    log('download', 'first review:', JSON.stringify(r), JSON.stringify(await faultState(page)));
    if (r.status !== 'done') throw new Error(`the review ended as ${r.status}: ${r.error || r.out}`);
    if (r.net !== 'lite') throw new Error(`with the full network unreachable the review should use lite, not ${r.net}`);
    if (!/lite/i.test(r.note)) throw new Error('the review should say it used the lite network: ' + r.note);
    if (r.secs > 60) throw new Error(`the stalled download took ${r.secs} s to give up on`);
    const r2 = await review(page, GAMES.b, { ms: 60000 });
    log('download', 'second review:', JSON.stringify(r2));
    if (r2.status !== 'done' || r2.net !== 'lite' || !r2.same) throw new Error('the second review should go straight to lite: ' + JSON.stringify(r2));
    if (r2.secs > 25) throw new Error(`the second review waited ${r2.secs} s for the full network again`);
    if (problems.length) throw new Error(problems.slice(0, 3).join(' | '));
  },

  async hiccups() {
    const { page, problems } = await phone(8794, { stallBook: true, hangBoots: 1, killAfter: 6 }, { net: 'lite', searchNet: 'lite' });
    const cdp = await page.createCDPSession();
    const r = await review(page, GAMES.c, {
      depth: 'standard', ms: 150000,
      during: async () => {
        await page.waitForFunction(() => (window.__run?.done || 0) >= 4 || window.__run?.status !== 'running', { timeout: 120000, polling: 200 });
        await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
        await sleep(3000);
        await cdp.send('Page.setWebLifecycleState', { state: 'active' });
      },
    });
    const F = await faultState(page);
    log('hiccups', JSON.stringify(r), JSON.stringify(F));
    if (r.status !== 'done') throw new Error(`the review ended as ${r.status}: ${r.error || r.out}`);
    if (F.hangs !== 1 || F.kills !== 1) throw new Error(`the faults didn't all happen: ${F.hangs} hung, ${F.kills} killed`);
    if (problems.length) throw new Error(problems.slice(0, 3).join(' | '));
  },
};

let failed = 0;
const picked = Object.entries(scenarios).filter(([n]) => !only.length || only.includes(n));
await Promise.all(picked.map(async ([name, fn]) => {
  try { log(name, '▶'); await fn(); console.log(`✓ ${name}`); } catch (e) { failed++; console.log(`✗ ${name}: ${e.message}`); }
}));
await browser.close();
for (const s of servers) s.kill();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
