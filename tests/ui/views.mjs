import puppeteer from 'puppeteer-core';

const actions = {
  maia: async (page) => {
    await page.click('[data-opp="maia"]');
    await page.evaluate(() => { for (const id of ['coachOn', 'threatOn']) { const b = document.getElementById(id); if (b && !b.checked) b.click(); } });
  },
  drill: async (page, id) => {
    await page.click(`[data-drill="${id}"]`);
    await page.waitForFunction(() => { const D = window.__retro.drills?.state; return D && !D.loading && (D.item || D.error); }, { timeout: 60000 });
  },
  streak: async (page) => {
    await page.click('[data-mode="streak"]');
  },
};

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const errs = [];
const views = (process.argv[2] || 'setup,play').split(',');
const sizes = (process.argv[3] || 'dark-desktop,phone').split(',');
const all = { 'dark-desktop': [{ width: 1280, height: 860 }, 'dark'], 'light-desktop': [{ width: 1280, height: 860 }, 'light'], phone: [{ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'light'], 'dark-phone': [{ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'dark'] };
for (const name of sizes) {
  const [vp, scheme] = all[name];
  const page = await browser.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  await page.setViewport(vp);
  for (const view of views) {
    const [tab, act, arg] = view.split(':');
    await page.goto('http://localhost:8765/#' + tab, { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    if (act) await actions[act](page, arg);
    await new Promise((r) => setTimeout(r, 900));
    await page.screenshot({ path: `out/view-${name}-${view.replace(/:/g, '-')}.png`, fullPage: name.endsWith('phone') && !act });
  }
  await page.close();
}
console.log(errs.length ? errs.join('\n') : 'ok');
await browser.close();
