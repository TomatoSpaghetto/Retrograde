import puppeteer from 'puppeteer-core';
const [, , out = 'out/boards-sheet.png', set = 'standard', size = '176'] = process.argv;
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 1200, deviceScaleFactor: 1 });
await page.goto('http://localhost:8765/index.html#setup', { waitUntil: 'load' });
await page.evaluate(async (set, size) => {
  const { BOARDS, installBoards } = await import('/js/boards.js');
  const L = await import('/js/looks.js');
  installBoards();
  const start = 'rnbqkbnr/pppp1ppp/8/8/4P3/5N2/PPPP1PPP/RNBQKB1R';
  const rows = start.split('/').map((r) => r.replace(/\d/g, (n) => '.'.repeat(+n)));
  const files = 'abcdefgh';
  const wrap = document.createElement('div');
  wrap.style.cssText = `display:grid;grid-template-columns:repeat(6,${size}px);gap:14px 12px;padding:12px;background:#24262b;position:fixed;inset:0;z-index:99999;overflow:auto;align-content:start`;
  for (const b of BOARDS) {
    const cell = document.createElement('div');
    cell.dataset.board = b.id;
    cell.innerHTML = `<div class="board" style="width:${size}px"><div class="squares"></div><div class="pieces"></div></div><div style="font:12px sans-serif;color:#ddd;margin-top:4px">${b.name}</div>`;
    const sq = cell.querySelector('.squares'), pcs = cell.querySelector('.pieces');
    for (let r = 7; r >= 0; r--) for (let f = 0; f < 8; f++) {
      const name = files[f] + (r + 1);
      const d = document.createElement('div');
      d.className = 'sq ' + ((f + r) % 2 ? 'light' : 'dark');
      if (name === 'e2' || name === 'e4') d.classList.add('last');
      if (name === 'f3') d.classList.add('sel');
      if (name === 'g5' || name === 'h4' || name === 'd4') d.classList.add('dest');
      if (name === 'e5') d.classList.add('cap', 'dest');
      if (name === 'e8') d.classList.add('check');
      if (f === 0) d.insertAdjacentHTML('beforeend', `<span class="rk">${r + 1}</span>`);
      if (r === 0) d.insertAdjacentHTML('beforeend', `<span class="fl">${files[f]}</span>`);
      sq.appendChild(d);
      const p = rows[7 - r][f];
      if (p !== '.') {
        const el = document.createElement('div');
        el.className = 'pc';
        el.style.transform = `translate(${f * 100}%, ${(7 - r) * 100}%)`;
        el.style.backgroundImage = `url("${L.pieceSrc(p, L.myLooks()[p === p.toUpperCase() ? 'w' : 'b'] && { set, color: p === p.toUpperCase() ? L.DEFAULT_COLOR.w : L.DEFAULT_COLOR.b })}")`;
        pcs.appendChild(el);
      }
    }
    wrap.appendChild(cell);
  }
  document.body.appendChild(wrap);
}, set, +size);
await new Promise((r) => setTimeout(r, 700));
const h = await page.evaluate(() => Math.ceil(document.body.lastElementChild.scrollHeight));
await page.setViewport({ width: 1400, height: Math.min(h, 2400), deviceScaleFactor: 1 });
await page.screenshot({ path: out });
await browser.close();
console.log(out);
