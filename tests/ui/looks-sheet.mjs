import puppeteer from 'puppeteer-core';
const [, , out = 'out/looks-sheet.png', white = '', black = '', only = '', sq = '#eeeed2,#769656', size = '52'] = process.argv;
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 });
await page.goto('http://localhost:8765/index.html#setup', { waitUntil: 'load' });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const html = await page.evaluate(async (white, black, only, sq, size) => {
  const L = await import('/js/looks.js');
  const [lt, dk] = sq.split(',');
  const styles = L.PIECE_STYLES.filter((s) => !only || only.split(',').includes(s.id));
  let h = `<div style="display:grid;grid-template-columns:auto repeat(24,${size}px);gap:0;padding:6px;background:#2a2a2e;font:12px sans-serif;color:#ddd;align-items:center">`;
  for (const s of styles) {
    const lw = { set: s.id, color: white || (s.suggest?.w ?? L.DEFAULT_COLOR.w) }, lb = { set: s.id, color: black || (s.suggest?.b ?? L.DEFAULT_COLOR.b) };
    h += `<div style="padding-right:8px;width:86px">${s.name}</div>`;
    let i = 0;
    for (const p of ['K', 'Q', 'R', 'B', 'N', 'P', 'K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p', 'k', 'q', 'r', 'b', 'n', 'p']) {
      const bg = (i < 6 || (i >= 12 && i < 18)) ? (i % 2 ? dk : lt) : (i % 2 ? lt : dk);
      h += `<div style="width:${size}px;height:${size}px;background:${bg} url('${L.pieceSrc(p, p === p.toUpperCase() ? lw : lb)}') center/100% no-repeat"></div>`;
      i++;
    }
  }
  return h + '</div>';
}, white, black, only, sq, +size);
await page.setContent(`<body style="margin:0">${html}</body>`);
await new Promise((r) => setTimeout(r, 400));
const box = await page.evaluate(() => { const r = document.body.firstElementChild.getBoundingClientRect(); return { x: 0, y: 0, width: Math.ceil(r.width), height: Math.ceil(r.height) }; });
await page.screenshot({ path: out, clip: box });
await browser.close();
if (errors.length) console.log('ERRORS', errors);
console.log(out);
