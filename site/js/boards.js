const svgUrl = (s) => `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}")`;

const noise = (base, freq, oct, seed, m, size = 480, type = 'fractalNoise') => svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><filter id="f" x="0" y="0" width="100%" height="100%"><feTurbulence type="${type}" baseFrequency="${freq}" numOctaves="${oct}" seed="${seed}" stitchTiles="stitch"/><feColorMatrix values="${m}"/></filter><rect width="100%" height="100%" fill="${base}"/><rect width="100%" height="100%" filter="url(#f)"/></svg>`);

const stars = (() => {
  let s = '';
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 140; i++) s += `<circle cx="${(rnd() * 400).toFixed(1)}" cy="${(rnd() * 400).toFixed(1)}" r="${(rnd() ** 3 * 1.6 + 0.35).toFixed(2)}" fill="#fff" opacity="${(0.35 + rnd() * 0.65).toFixed(2)}"/>`;
  return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><radialGradient id="n" cx=".3" cy=".35" r=".6"><stop offset="0" stop-color="#5b2a86" stop-opacity=".75"/><stop offset="1" stop-color="#0b0b1e" stop-opacity="0"/></radialGradient><radialGradient id="m" cx=".78" cy=".72" r=".5"><stop offset="0" stop-color="#1d4e89" stop-opacity=".7"/><stop offset="1" stop-color="#0b0b1e" stop-opacity="0"/></radialGradient></defs><rect width="400" height="400" fill="#0b0b1e"/><rect width="400" height="400" fill="url(#n)"/><rect width="400" height="400" fill="url(#m)"/>${s}</svg>`);
})();

const grid = (color, w, size) => `linear-gradient(90deg,${color} 0 ${w},transparent ${w}) 0 0/${size} ${size},linear-gradient(180deg,${color} 0 ${w},transparent ${w}) 0 0/${size} ${size}`;

export const BOARDS = [
  { id: 'slate', name: 'Slate', l: '#dfe4e8', d: '#7c94a9' },
  { id: 'green', name: 'Tournament', l: '#ebecd0', d: '#779556' },
  { id: 'brown', name: 'Club', l: '#f0d9b5', d: '#b58863' },
  { id: 'walnut', name: 'Walnut', l: '#ecd8b4', d: '#b08458' },
  { id: 'maple', name: 'Maple wood', l: 'rgba(255,240,215,.05)', d: 'rgba(120,62,22,.62)', ml: '#e7c99a', md: '#9c6637', cl: '#8a5a30', cd: '#f1dcb8',
    under: `${noise('#e6c48f', '.0035 .09', 3, 5, '0 0 0 0 .45 0 0 0 0 .25 0 0 0 0 .08 1.6 0 0 0 -.62')} center/cover` },
  { id: 'marble', name: 'Marble', l: 'rgba(255,255,255,.12)', d: 'rgba(58,66,78,.58)', ml: '#ecebe7', md: '#8c929b', cl: '#6d737c', cd: '#f2f1ee',
    under: `${noise('#efeeea', '.006 .011', 5, 4, '0 0 0 0 .5 0 0 0 0 .52 0 0 0 0 .56 -3.4 0 0 0 1.15', 480, 'turbulence')} center/cover` },
  { id: 'stone', name: 'Stone', l: 'rgba(255,255,255,.1)', d: 'rgba(40,44,52,.5)', ml: '#c9c6c0', md: '#7c7b7a', cl: '#5b5a58', cd: '#e6e3de',
    under: `${noise('#c8c4bd', '.045', 4, 9, '0 0 0 0 .3 0 0 0 0 .3 0 0 0 0 .3 .9 0 0 0 -.18')} center/cover` },
  { id: 'ice', name: 'Ice', l: '#e9f4fb', d: '#8fb9d6' },
  { id: 'ocean', name: 'Ocean', l: '#d5ebef', d: '#3f87a1' },
  { id: 'coral', name: 'Coral', l: '#f7e4da', d: '#d8826c' },
  { id: 'sand', name: 'Desert', l: '#f2e3c4', d: '#c89658' },
  { id: 'lavender', name: 'Lavender', l: '#ede5f7', d: '#9985c4' },
  { id: 'candy', name: 'Candy', l: '#ffe8f1', d: '#ee8fb4' },
  { id: 'mint', name: 'Mint', l: '#e6f6ee', d: '#6fb595' },
  { id: 'forest', name: 'Forest', l: '#d3dfc8', d: '#4c6a45' },
  { id: 'sunset', name: 'Sunset', l: 'rgba(255,255,255,.34)', d: 'rgba(60,10,40,.28)', ml: '#f7c48e', md: '#c2597a', cl: '#8d3c5d', cd: '#ffe3cc',
    under: 'linear-gradient(135deg,#ffd27f 0%,#f7906a 45%,#c84f7f 75%,#6b3d8f 100%)' },
  { id: 'newsprint', name: 'Newsprint', l: '#f3f0e7', d: '#cfcabd', cl: '#6f6b62', cd: '#f7f5ef',
    dImg: 'radial-gradient(circle,rgba(40,38,34,.45) 0 1.1px,transparent 1.3px) 0 0/4px 4px' },
  { id: 'arcade', name: '8-bit', l: '#c4d67a', d: '#5d8a3a', cl: '#35561f', cd: '#e1ecb4',
    lImg: 'conic-gradient(rgba(0,0,0,.06) 25%,transparent 0 50%,rgba(0,0,0,.06) 0 75%,transparent 0) 0 0/6px 6px',
    dImg: 'conic-gradient(rgba(0,0,0,.1) 25%,transparent 0 50%,rgba(0,0,0,.1) 0 75%,transparent 0) 0 0/6px 6px' },
  { id: 'blueprint', name: 'Blueprint', l: '#2d6aa8', d: '#1f4f86', cl: '#bcd6f2', cd: '#bcd6f2', dark: true,
    over: { background: `${grid('rgba(220,236,255,.55)', '1px', '12.5%')},${grid('rgba(220,236,255,.13)', '1px', '3.125%')}`, border: 'rgba(220,236,255,.6)' } },
  { id: 'midnight', name: 'Midnight', l: '#5e6d8c', d: '#2d3652', cl: '#c9d3ea', cd: '#aab6d3', dark: true },
  { id: 'charcoal', name: 'Charcoal', l: '#6b6e74', d: '#3a3c41', cl: '#2a2c30', cd: '#c9cbcf', dark: true },
  { id: 'cosmos', name: 'Cosmos', l: 'rgba(170,180,255,.2)', d: 'rgba(0,0,10,.32)', ml: '#4a4470', md: '#1a1733', cl: '#d8d2ff', cd: '#a9a2e0', dark: true,
    under: `${stars} center/cover` },
  { id: 'neon', name: 'Neon grid', l: '#1f1b30', d: '#08070d', cl: '#5ee9ff', cd: '#5ee9ff', dark: true,
    last: 'rgba(255,70,210,.3)', sel: 'rgba(80,230,255,.32)', dot: 'rgba(110,235,255,.62)', glow: '0 0 18px rgba(80,220,255,.35),0 0 2px rgba(80,220,255,.9)',
    over: { background: grid('#4fe3ff', '1.5px', '12.5%'), border: '#4fe3ff', filter: 'drop-shadow(0 0 2px #36d8ff) drop-shadow(0 0 5px rgba(54,216,255,.7))' } },
  { id: 'contrast', name: 'High contrast', l: '#ffffff', d: '#5b5b5b', cl: '#333', cd: '#fff' },
];

export function boardCss() {
  let vars = '', root = '', swatch = '';
  const plain = ':not(.last):not(.sel):not(.check):not(.wild)';
  for (const b of BOARDS) {
    const v = [`--sq-l:${b.l}`, `--sq-d:${b.d}`, `--mini-l:${b.ml || b.l}`, `--mini-d:${b.md || b.d}`, `--co-l:${b.cl || b.md || b.d}`, `--co-d:${b.cd || b.ml || b.l}`];
    if (b.last) v.push(`--last:${b.last}`);
    if (b.sel) v.push(`--sel:${b.sel}`);
    v.push(`--dot:${b.dot || (b.dark ? 'rgba(255,255,255,.34)' : 'rgba(10,20,30,.28)')}`);
    vars += `[data-board="${b.id}"]{${v.join(';')}}`;
    const r = `:root[data-board="${b.id}"]`;
    const w = `:root .bswatch[data-board="${b.id}"]`;
    const over = b.over ? `content:"";position:absolute;inset:0;pointer-events:none;background:${b.over.background};box-shadow:inset 0 0 0 1.5px ${b.over.border}${b.over.filter ? `;filter:${b.over.filter}` : ''}` : '';
    if (b.under) { root += `${r} .squares{background:${b.under}}`; swatch += `${w} .squares{background:${b.under}}`; }
    if (b.lImg) root += `${r} .sq.light${plain}{background:${b.lImg},${b.l}}`;
    if (b.dImg) root += `${r} .sq.dark${plain}{background:${b.dImg},${b.d}}`;
    if (over) { root += `${r} .squares::after{${over}}`; swatch += `${w} .squares::after{${over}}`; }
    if (b.glow) root += `${r} .board{box-shadow:${b.glow}}`;
  }
  return vars + root + ':root .bswatch .squares{background:none}:root .bswatch .squares::after{content:none}' + swatch + ':root .look-preview.squares::after{background-size:calc(100% / 6) 50%}';
}

export function installBoards() {
  let el = document.getElementById('boardThemes');
  if (!el) {
    el = document.createElement('style');
    el.id = 'boardThemes';
    document.head.appendChild(el);
  }
  el.textContent = boardCss();
}

export function boardById(id) {
  return BOARDS.find((b) => b.id === id) || BOARDS[0];
}
