// Screenshots of each tab in light/dark and at phone width.
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const errs = [];
for (const [name, vp, scheme] of [['dark-desktop', { width: 1280, height: 860 }, 'dark'], ['phone', { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'light']]) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  await page.setViewport(vp);
  for (const tab of (process.argv[2] || 'setup,play').split(',')) {
    await page.goto('http://localhost:8765/#' + tab, { waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await new Promise((r) => setTimeout(r, 900));
    await page.screenshot({ path: `out/view-${name}-${tab}.png`, fullPage: name === 'phone' });
  }
  await page.close();
}
console.log(errs.length ? errs.join('\n') : 'ok');
await browser.close();
