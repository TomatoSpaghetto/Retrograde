// Checks the CDN loading path (served locally under /_cdn) by running a quick evaluation.
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
page.on('console', (m) => console.log('>', m.type(), m.text()));
page.on('pageerror', (e) => console.log('pageerror', e.message));
for (const q of ['?cdn=local', '']) {
  await page.goto('http://localhost:8765/' + q + '#play', { waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  const r = await page.evaluate(async () => {
    const { Engine } = await import('/js/engine.js');
    const e = new Engine('t'); const t = performance.now();
    const ev = await e.evaluate('r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4', 40000);
    return { ms: Math.round(performance.now() - t), ev };
  });
  console.log(q || '(local vendor)', JSON.stringify(r));
}
await browser.close();
