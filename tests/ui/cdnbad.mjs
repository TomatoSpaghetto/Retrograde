import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://localhost:8765/?cdn=local#play', { waitUntil: 'load' });
await page.waitForSelector('.sq[data-sq="e4"]');
console.log(await page.evaluate(async () => {
  const { Engine } = await import('/js/engine.js');
  const e = new Engine('t');
  try { await Promise.race([e.start(), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 8000))]); return 'STARTED (bad!)'; }
  catch (err) { return 'refused: ' + err.message; }
}));
await browser.close();
