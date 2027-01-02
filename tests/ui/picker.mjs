import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';

const PORT = 8786;
const BASE = `http://localhost:${PORT}/`;
const server = spawn(process.execPath, ['serve.mjs', '--local', '--port', String(PORT)], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(400);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const problems = [];
const log = (...a) => console.log(...a);
async function waitFor(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return; await sleep(50); }
  throw new Error('timeout: ' + what);
}

async function openPage(vp = { width: 1280, height: 900 }) {
  const page = await browser.newPage();
  await page.setViewport(vp);
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) problems.push(`[console] ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  await page.goto(BASE + '#play', { waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await page.evaluate(() => localStorage.removeItem('retrograde.looks.v1'));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await page.click('#engineBtn');
  await page.waitForSelector('#lookSec [data-picker="w"]', { visible: true });
  return page;
}

const prefs = (page) => page.evaluate(async () => {
  const L = await import('/js/looks.js');
  const p = L.lookPrefs();
  const w = L.toOklch(p.white), b = L.toOklch(p.black);
  return { white: p.white, black: p.black, wl: w.l, wc: w.c, wh: w.h, bl: b.l, bc: b.c, bh: b.h };
});
const near = (a, b, d) => Math.abs(a - b) <= d;

async function dragOn(page, sel, from, to, steps = 8) {
  const r = await page.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  const at = ([fx, fy]) => [r.x + fx * r.w, r.y + fy * r.h];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(...at([from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps]));
  await page.mouse.up();
}

const steps = {
  async picker() {
    const page = await openPage();
    if (await page.$('input[type=color]')) throw new Error('the system colour input should be gone');
    await page.click('[data-picker="w"]');
    await page.waitForSelector('#cp-w', { visible: true });
    const st = await page.evaluate(() => ({ expanded: document.querySelector('[data-picker="w"]').getAttribute('aria-expanded'), focus: document.activeElement?.className, hex: document.querySelector('#cp-w .cp-hex').value }));
    log('opened:', JSON.stringify(st));
    if (st.expanded !== 'true' || st.focus !== 'cp-pad') throw new Error('opening should expand the picker and focus its pad');
    await dragOn(page, '#cp-w .cp-pad', [0.05, 0.05], [1.3, 1.4]);
    await waitFor(async () => (await prefs(page)).wl < 0.75, 2000, 'the drag to reach the darkest, most vivid White');
    let p = await prefs(page);
    log('dragged past the bottom-right corner:', p.white, `L ${p.wl.toFixed(3)} C ${p.wc.toFixed(3)}`);
    if (p.wl < 0.718 || p.wc < 0.06) throw new Error('the corner should be the darkest allowed White at full strength');
    const kingBg = await page.$eval('#lookPreview i', (e) => e.style.backgroundImage);
    if (!kingBg.includes(p.white.slice(1))) throw new Error('the preview should show the new White');
    await dragOn(page, '#cp-w .cp-pad', [0.5, 0.5], [4, 0.5]);
    await sleep(200);
    if (!(await page.$eval('#engineDialog', (e) => e.open))) throw new Error('a drag that ends outside the dialog must not close it');
    await page.click('#cp-w .cp-hue', { offset: { x: 5, y: 8 } });
    await sleep(300);
    const before = (await prefs(page)).wh;
    await dragOn(page, '#cp-w .cp-hue', [0.05, 0.5], [0.66, 0.5], 6);
    await sleep(300);
    p = await prefs(page);
    log('hue dragged:', Math.round(before), '→', Math.round(p.wh), p.white);
    if (!near(p.wh, 240, 25)) throw new Error('dragging two thirds along the hue bar should give a blue');
    await page.focus('#cp-w .cp-pad');
    await page.keyboard.press('PageUp');
    await page.keyboard.press('Home');
    await sleep(250);
    p = await prefs(page);
    if (p.white !== '#ffffff') throw new Error('PageUp then Home should give pure white, got ' + p.white);
    await page.keyboard.press('PageDown');
    for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.down('Shift'); await page.keyboard.press('ArrowUp'); await page.keyboard.up('Shift');
    await sleep(250);
    p = await prefs(page);
    const vt = await page.$eval('#cp-w .cp-pad', (e) => e.getAttribute('aria-valuetext'));
    log('keys:', p.white, `L ${p.wl.toFixed(3)}`, '|', vt);
    if (!near(p.wl, 0.72 + 0.28 * 0.1, 0.02)) throw new Error('PageDown then Shift+Up should be a tenth of the way up the range');
    await page.click('#cp-w .cp-hex', { clickCount: 3 });
    await page.keyboard.type('#123456');
    await page.keyboard.press('Enter');
    await sleep(250);
    p = await prefs(page);
    const typed = await page.evaluate(() => ({ box: document.querySelector('#cp-w .cp-hex').value, note: document.getElementById('lookNote').textContent }));
    log('typed #123456:', p.white, `L ${p.wl.toFixed(3)}`, '|', typed.box, '|', typed.note);
    if (p.wl < 0.718 || typed.box !== p.white || !/Lightened/.test(typed.note)) throw new Error('a dark colour typed for White should be lightened, shown and explained');
    await page.click('#cp-w .cp-hex', { clickCount: 3 });
    await page.keyboard.type('f5a25a');
    await sleep(250);
    p = await prefs(page);
    if (p.white !== '#f5a25a') throw new Error('a valid colour typed without # should be used as it is, got ' + p.white);
    await page.click('[data-color="#7ebef4"]');
    await sleep(300);
    const synced = await page.$eval('#cp-w .cp-hex', (e) => e.value);
    if (synced !== '#7ebef4') throw new Error('choosing a swatch should update the open picker, got ' + synced);
    await page.click('[data-picker="b"]');
    await page.waitForSelector('#cp-b', { visible: true });
    if (await page.$eval('#cp-w', (e) => !e.hidden)) throw new Error('opening Black should close White');
    await dragOn(page, '#cp-b .cp-pad', [0.5, 0.5], [1.2, -0.3]);
    await sleep(300);
    p = await prefs(page);
    log('Black dragged past the top-right corner:', p.black, `L ${p.bl.toFixed(3)} C ${p.bc.toFixed(3)}`);
    if (p.bl > 0.422 || p.bl < 0.39) throw new Error('the top of the Black pad should be the lightest allowed Black');
    await page.click('#cp-b .cp-hex', { clickCount: 3 });
    await page.keyboard.type('#ffffff');
    await page.keyboard.press('Tab');
    await sleep(250);
    p = await prefs(page);
    const note = await page.$eval('#lookNote', (e) => e.textContent);
    log('typed #ffffff for Black:', p.black, `L ${p.bl.toFixed(3)}`, '|', note);
    if (p.bl > 0.422 || !/Darkened/.test(note)) throw new Error('white typed for Black should be darkened and explained');
    await page.focus('#cp-b .cp-pad');
    await page.keyboard.press('Escape');
    await sleep(200);
    const esc = await page.evaluate(() => ({ open: !document.getElementById('cp-b').hidden, dialog: document.getElementById('engineDialog').open, focus: document.activeElement?.dataset?.picker }));
    log('Escape:', JSON.stringify(esc));
    if (esc.open || !esc.dialog || esc.focus !== 'b') throw new Error('Escape should close only the picker and return focus to its swatch');
    await page.click('[data-picker="w"]');
    await page.waitForSelector('#cp-w', { visible: true });
    await page.screenshot({ path: 'out/picker-desktop.png' });
    await page.click('#cp-w .cp-done');
    if (await page.$eval('#cp-w', (e) => !e.hidden)) throw new Error('Done should close the picker');
    await page.click('[data-picker="w"]');
    await page.waitForSelector('#cp-w', { visible: true });
    await page.evaluate(() => document.getElementById('engineDialog').close());
    await page.click('#engineBtn');
    await page.waitForSelector('[data-picker="w"]', { visible: true });
    if (await page.$eval('#cp-w', (e) => !e.hidden)) throw new Error('closing Settings should close the picker');
    await page.close();
  },
  async random() {
    const page = await openPage({ width: 1100, height: 900 });
    const bad = [];
    for (const side of ['w', 'b']) {
      await page.click(`[data-picker="${side}"]`);
      await page.waitForSelector(`#cp-${side}`, { visible: true });
      await page.$eval(`#cp-${side}`, (e) => e.scrollIntoView({ block: 'center' }));
      const pad = await page.$eval(`#cp-${side} .cp-pad`, (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
      const hue = await page.$eval(`#cp-${side} .cp-hue`, (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
      for (let i = 0; i < 24; i++) {
        await page.mouse.click(hue.x + Math.random() * hue.w, hue.y + hue.h / 2);
        await page.mouse.click(pad.x + Math.random() * pad.w, pad.y + Math.random() * pad.h);
        await sleep(20);
        const p = await prefs(page);
        const l = side === 'w' ? p.wl : p.bl;
        if (side === 'w' ? l < 0.718 : l > 0.422) bad.push(`${side} ${side === 'w' ? p.white : p.black} L${l.toFixed(3)}`);
      }
    }
    log(`48 random picks: ${bad.length ? bad.join(', ') : 'all inside each side\'s range'}`);
    if (bad.length) throw new Error('some picks broke the side limits');
    await page.close();
  },
  async phone() {
    const page = await openPage({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.tap('[data-picker="w"]');
    await page.waitForSelector('#cp-w', { visible: true });
    await page.$eval('#cp-w', (e) => e.scrollIntoView({ block: 'center' }));
    const box = await page.$eval('#cp-w .cp-pad', (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
    const before = (await prefs(page)).white;
    await page.touchscreen.touchStart(box.x + box.w * 0.2, box.y + box.h * 0.2);
    for (let i = 1; i <= 6; i++) await page.touchscreen.touchMove(box.x + box.w * (0.2 + 0.12 * i), box.y + box.h * (0.2 + 0.12 * i));
    await page.touchscreen.touchEnd();
    await sleep(300);
    const p = await prefs(page);
    log('touch drag on a phone:', before, '→', p.white, `L ${p.wl.toFixed(3)}`);
    if (p.white === before || p.wl < 0.718) throw new Error('dragging with a finger should change the colour within the limits');
    await page.screenshot({ path: 'out/picker-phone.png' });
    await page.close();
  },
  async dark() {
    const page = await browser.newPage();
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await page.setViewport({ width: 1100, height: 900 });
    page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
    await page.goto(BASE + '#play', { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await page.click('#engineBtn');
    await page.waitForSelector('[data-picker="b"]', { visible: true });
    await page.click('[data-picker="b"]');
    await page.waitForSelector('#cp-b', { visible: true });
    await page.screenshot({ path: 'out/picker-dark.png' });
    await page.close();
  },
};

const only = process.argv.slice(2);
let failed = 0;
try {
  for (const [name, fn] of Object.entries(steps)) {
    if (only.length && !only.includes(name)) continue;
    const t = Date.now();
    try { await fn(); log('✓', name, `(${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (e) { failed++; log('✗', name, e.message); }
  }
} finally {
  await browser.close();
  server.kill();
}
if (problems.length) { log('PROBLEMS:'); for (const p of problems) log('  ' + p); }
process.exit(failed || problems.length ? 1 : 0);
