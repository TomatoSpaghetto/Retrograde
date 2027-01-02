import { SHAPES, PIXELS } from './art/shapes.js';
import { PIECES } from './pieces.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

function rgbOf(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const gam = (c) => Math.round(clamp(c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055, 0, 1) * 255);

export function toOklch(hex) {
  const [r, g, b] = rgbOf(hex).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: (Math.atan2(B, A) * 180 / Math.PI + 360) % 360 };
}

function labRgb(L, A, B) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

export function fromOklch(l, c, h) {
  const r = h * Math.PI / 180;
  const inGamut = (v) => v.every((x) => x >= -1e-4 && x <= 1 + 1e-4);
  let rgb = labRgb(l, c * Math.cos(r), c * Math.sin(r));
  if (!inGamut(rgb)) {
    let lo = 0, hi = c;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(labRgb(l, mid * Math.cos(r), mid * Math.sin(r)))) lo = mid; else hi = mid;
    }
    rgb = labRgb(l, lo * Math.cos(r), lo * Math.sin(r));
  }
  return '#' + rgb.map((v) => gam(v).toString(16).padStart(2, '0')).join('');
}

export function maxChroma(l, h) {
  const r = h * Math.PI / 180, ca = Math.cos(r), sa = Math.sin(r);
  const ok = (c) => labRgb(l, c * ca, c * sa).every((x) => x >= -1e-4 && x <= 1 + 1e-4);
  let lo = 0, hi = 0.4;
  for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; }
  return lo;
}

export function oklchBytes(l, c, h) {
  const r = h * Math.PI / 180;
  return labRgb(l, c * Math.cos(r), c * Math.sin(r)).map(gam);
}

export const SIDE_L = { w: [0.72, 1], b: [0, 0.42] };
export const DEFAULT_COLOR = { w: '#f4f1ea', b: '#2b2d33' };

export function fitSide(hex, side) {
  if (!HEX.test(String(hex || ''))) return DEFAULT_COLOR[side];
  const h = '#' + rgbOf(hex).map((v) => v.toString(16).padStart(2, '0')).join('');
  const o = toOklch(h);
  const [a, b] = SIDE_L[side];
  return o.l >= a - 1e-3 && o.l <= b + 1e-3 ? h : fromOklch(clamp(o.l, a, b), o.c, o.h);
}

export const WHITE_SWATCHES = ['#ffffff', '#f4f1ea', '#f1e3c6', '#e6ebf0', '#f7d6de', '#d5e7fa', '#e1c349', '#f5a25a', '#f59c8e', '#f48edf', '#b6acf4', '#7ebef4', '#4acae6', '#4dd3a1'];
export const BLACK_SWATCHES = ['#1f2024', '#2b2d33', '#3e4149', '#3c2a1f', '#1d2a4d', '#1e3a2b', '#4d1626', '#3b2152', '#123c42', '#5a2414'];

function palette(hex, side) {
  const base = fitSide(hex, side);
  const { l, c, h } = toOklch(base);
  const at = (L, cm = 1) => fromOklch(clamp(L, 0, 1), c * cm, h);
  const spin = (L, dh, cm = 1) => fromOklch(clamp(L, 0, 1), Math.max(c, 0.03) * cm, (h + dh + 360) % 360);
  if (side === 'w') return { side, base, l, c, h, at, spin, hi: at(l + 0.07), lo: at(l - 0.15), deep: at(l - 0.32), ink: at(0.24, 0.55), detail: at(0.26, 0.55), glow: base, core: at(Math.min(1, l + 0.1), 0.45) };
  return { side, base, l, c, h, at, spin, hi: at(l + 0.12), lo: at(l - 0.07), deep: at(l - 0.13), ink: at(0.1, 0.5), detail: at(0.82, 0.45), glow: at(0.72, 1.5), core: at(0.9, 0.6) };
}

const TOPS = { K: 3.5, Q: 7.4, R: 16, B: 8.5, N: 13.4, P: 27 };

function silhouette(p, attrs = '') {
  const s = SHAPES[p];
  let out = `<path d="${s.body}"${attrs}/>`;
  for (const [x, y, r] of s.balls || []) out += `<circle cx="${x}" cy="${y}" r="${r}"${attrs}/>`;
  return out;
}

function detailD(p) {
  const s = SHAPES[p];
  let d = (s.lines || []).map(([w, y]) => `M${50 - w / 2} ${y}H${50 + w / 2}`).join('');
  if (s.cut) d += s.cut;
  return d;
}

function faceMarks(p, color, w = 1.8) {
  const s = SHAPES[p];
  if (p !== 'N') return '';
  return `<circle cx="${s.eye[0]}" cy="${s.eye[1]}" r="${s.eye[2]}" fill="${color}"/><path d="${s.nostril}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/><path d="${s.mane}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`;
}

const clip = (p) => `<clipPath id="c">${silhouette(p)}</clipPath>`;
const svg = (defs, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${defs ? `<defs>${defs}</defs>` : ''}${body}</svg>`;
const details = (p, color, w) => `<path d="${detailD(p)}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" clip-path="url(#c)"/>`;

let raster = null;
function cells(p, n, need = 3) {
  const key = p + n + need;
  raster ??= new Map();
  if (raster.has(key)) return raster.get(key);
  let ctx = null;
  try { ctx = (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas')).getContext('2d'); } catch { return new Set(); }
  const s = SHAPES[p];
  const path = new Path2D(s.body);
  for (const [x, y, r] of s.balls || []) { const c = new Path2D(); c.arc(x, y, r, 0, Math.PI * 2); path.addPath(c); }
  const size = 100 / n;
  const on = new Set();
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let hits = 0;
    for (const [dx, dy] of [[0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7], [0.5, 0.5]]) if (ctx.isPointInPath(path, (i + dx) * size, (j + dy) * size)) hits++;
    if (hits >= need) on.add(j * n + i);
  }
  raster.set(key, on);
  return on;
}

const STYLES = {
  standard: {
    name: 'Standard',
    draw(p, pal) {
      const src = PIECES[pal.side === 'w' ? p : p.toLowerCase()];
      let s = atob(src.split(',')[1]);
      if (pal.side === 'w') s = s.replaceAll('fill="#fff"', `fill="${pal.base}"`);
      else s = s.replaceAll('fill="#000"', `fill="${pal.base}"`).replace('<svg ', `<svg fill="${pal.base}" `);
      return s;
    },
  },
  classic: {
    name: 'Classic',
    draw(p, pal) {
      return svg(clip(p), `<g fill="${pal.base}" stroke="${pal.ink}" stroke-width="2.4" stroke-linejoin="round">${silhouette(p)}</g>${details(p, pal.detail, 2)}${faceMarks(p, pal.detail)}`);
    },
  },
  neon: {
    name: 'Neon',
    suggest: { w: '#ffc2f4', b: '#35104f' },
    draw(p, pal) {
      const w = pal.side === 'w';
      const line = (col, sw, extra = '') => `<g fill="none" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"${extra}>${silhouette(p)}<path d="${detailD(p)}" clip-path="url(#c)"/>${p === 'N' ? `<path d="${SHAPES.N.mane}"/><path d="${SHAPES.N.nostril}"/>` : ''}</g>`;
      const glow = w ? pal.at(Math.max(pal.l - 0.06, 0.74), 2.4) : pal.glow;
      const core = w ? pal.at(0.97, 0.25) : pal.core;
      const fill = w ? `<g fill="${glow}" opacity=".12">${silhouette(p)}</g>` : `<g fill="${pal.base}">${silhouette(p)}</g>`;
      const eye = p === 'N' ? `<circle cx="${SHAPES.N.eye[0]}" cy="${SHAPES.N.eye[1]}" r="1.9" fill="${core}"/>` : '';
      return svg(`${clip(p)}<filter id="b" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.8"/></filter><filter id="u" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="1.4"/></filter>`,
        `${line('#000', 4.4, ' filter="url(#u)" opacity=".3"')}${fill}${line(glow, 6, ' filter="url(#b)" opacity=".9"')}${line(glow, w ? 2.9 : 2.4)}${line(core, w ? 1.15 : 0.95)}${eye}`);
    },
  },
  glass: {
    name: 'Glass',
    draw(p, pal) {
      const w = pal.side === 'w';
      const t = TOPS[p];
      return svg(`${clip(p)}<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${pal.hi}" stop-opacity=".96"/><stop offset=".55" stop-color="${pal.base}" stop-opacity="${w ? 0.86 : 0.88}"/><stop offset="1" stop-color="${w ? pal.deep : pal.lo}" stop-opacity=".96"/></linearGradient><linearGradient id="r" gradientUnits="userSpaceOnUse" x1="26" y1="0" x2="74" y2="0"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${w ? 0.22 : 0.35}"/></linearGradient><linearGradient id="s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".35" stop-color="#fff" stop-opacity="${w ? 0.75 : 0.4}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
        `<g fill="url(#g)" stroke="${w ? pal.at(pal.l - 0.42, 0.6) : pal.glow}" stroke-opacity="${w ? 0.95 : 0.55}" stroke-width="1.8" stroke-linejoin="round">${silhouette(p)}</g><rect width="100" height="100" fill="url(#r)" clip-path="url(#c)"/><rect x="33" y="${t}" width="9" height="${92 - t}" fill="url(#s)" clip-path="url(#c)"/><rect x="58" y="${t}" width="4" height="${92 - t}" fill="url(#s)" opacity=".5" clip-path="url(#c)"/><g fill="none" stroke="#fff" stroke-opacity="${w ? 0.5 : 0.25}" stroke-width=".8">${silhouette(p)}</g>${details(p, w ? pal.lo : pal.glow, 1.3)}${faceMarks(p, w ? pal.deep : pal.glow, 1.4)}`);
    },
  },
  metal: {
    name: 'Metal',
    suggest: { w: '#e8e6e1', b: '#3a3d44' },
    draw(p, pal) {
      const w = pal.side === 'w';
      const shine = pal.at(Math.min(1, pal.l + (w ? 0.2 : 0.34)), 0.6);
      return svg(`${clip(p)}<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="24" y1="0" x2="76" y2="0"><stop offset="0" stop-color="${pal.deep}"/><stop offset=".18" stop-color="${pal.lo}"/><stop offset=".34" stop-color="${shine}"/><stop offset=".46" stop-color="${pal.base}"/><stop offset=".64" stop-color="${pal.hi}"/><stop offset=".82" stop-color="${pal.lo}"/><stop offset="1" stop-color="${pal.deep}"/></linearGradient>`,
        `<g fill="url(#g)" stroke="${w ? pal.deep : pal.ink}" stroke-width="1.9" stroke-linejoin="round">${silhouette(p)}</g><g transform="translate(0 .9)">${details(p, w ? pal.deep : pal.ink, 1.2)}</g>${details(p, shine, 1.2)}${faceMarks(p, w ? pal.deep : shine, 1.5)}`);
    },
  },
  marble: {
    name: 'Marble',
    draw(p, pal) {
      const w = pal.side === 'w';
      const vein = w ? pal.at(pal.l - 0.3, 0.35) : pal.at(pal.l + 0.32, 0.5);
      const [r, g, b] = rgbOf(vein).map((v) => (v / 255).toFixed(3));
      return svg(`${clip(p)}<filter id="v" x="0" y="0" width="100%" height="100%"><feTurbulence type="turbulence" baseFrequency=".028 .05" numOctaves="4" seed="${'KQRBNP'.indexOf(p) + 3}"/><feColorMatrix type="matrix" values="0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} -4.2 0 0 0 1.25"/></filter>`,
        `<g fill="${pal.base}" stroke="${pal.ink}" stroke-width="2" stroke-linejoin="round">${silhouette(p)}</g><rect width="100" height="100" filter="url(#v)" clip-path="url(#c)" opacity=".8"/><g fill="none" stroke="${pal.ink}" stroke-width="2" stroke-linejoin="round">${silhouette(p)}</g>${details(p, pal.detail, 1.6)}${faceMarks(p, pal.detail, 1.6)}`);
    },
  },
  wood: {
    name: 'Wood',
    suggest: { w: '#efd3a3', b: '#4a2c1a' },
    draw(p, pal) {
      const w = pal.side === 'w';
      const grain = pal.at(pal.l - (w ? 0.2 : -0.1), 1.2);
      const [r, g, b] = rgbOf(grain).map((v) => (v / 255).toFixed(3));
      return svg(`${clip(p)}<filter id="v" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".012 .34" numOctaves="3" seed="${'KQRBNP'.indexOf(p) + 11}"/><feColorMatrix type="matrix" values="0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 5.5 0 0 0 -2.5"/></filter><linearGradient id="s" gradientUnits="userSpaceOnUse" x1="24" y1="0" x2="76" y2="0"><stop offset="0" stop-color="#000" stop-opacity=".25"/><stop offset=".35" stop-color="#fff" stop-opacity=".22"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".3"/></linearGradient>`,
        `<g fill="${pal.base}">${silhouette(p)}</g><rect width="100" height="100" filter="url(#v)" clip-path="url(#c)" opacity=".75"/><rect width="100" height="100" fill="url(#s)" clip-path="url(#c)"/><g fill="none" stroke="${w ? pal.deep : pal.ink}" stroke-width="1.8" stroke-linejoin="round">${silhouette(p)}</g>${details(p, w ? pal.deep : pal.detail, 1.5)}${faceMarks(p, w ? pal.deep : pal.detail, 1.5)}`);
    },
  },
  candy: {
    name: 'Candy',
    suggest: { w: '#ffd6e8', b: '#6a1035' },
    draw(p, pal) {
      const w = pal.side === 'w';
      const fill = pal.at(pal.l, 1.5);
      const rim = pal.at(pal.l - (w ? 0.3 : 0.12), 1.4);
      const t = TOPS[p];
      return svg(`${clip(p)}<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${w ? 0.14 : 0.3}"/></linearGradient>`,
        `<g fill="${fill}" stroke="${rim}" stroke-width="3.8" stroke-linejoin="round">${silhouette(p)}</g><rect width="100" height="100" fill="url(#g)" clip-path="url(#c)"/><path d="M40 ${t + 9}V${Math.max(t + 14, 70)}" stroke="#fff" stroke-opacity="${w ? 0.8 : 0.45}" stroke-width="3.4" stroke-linecap="round" clip-path="url(#c)"/><circle cx="40" cy="${t + 4.5}" r="1.7" fill="#fff" fill-opacity="${w ? 0.85 : 0.5}" clip-path="url(#c)"/>${details(p, rim, 2)}${faceMarks(p, rim, 2)}`);
    },
  },
  paper: {
    name: 'Papercraft',
    draw(p, pal) {
      const w = pal.side === 'w';
      return svg(clip(p), `<g transform="translate(2.4 2.8)" fill="#000" fill-opacity=".26">${silhouette(p)}</g><g transform="translate(1 1.2)" fill="${pal.lo}">${silhouette(p)}</g><g fill="${pal.base}" stroke="${w ? pal.at(pal.l - 0.3, 0.6) : pal.hi}" stroke-width="${w ? 0.9 : 0.9}" stroke-opacity="${w ? 0.7 : 1}">${silhouette(p)}</g>${details(p, pal.lo, 1.8)}<g transform="translate(0 -.9)">${details(p, pal.hi, .9)}</g>${faceMarks(p, w ? pal.deep : pal.detail, 1.6)}`);
    },
  },
  crystal: {
    name: 'Crystal',
    suggest: { w: '#dff4ff', b: '#2a1450' },
    draw(p, pal) {
      const w = pal.side === 'w';
      const d = w ? [-0.16, 0.04, -0.06, 0.08, -0.1, 0.02, -0.18] : [-0.06, 0.1, 0.02, 0.16, -0.02, 0.08, -0.08];
      const stripes = d.map((k, i) => `<rect x="${22 + i * 8}" y="0" width="8.4" height="100" fill="${pal.at(pal.l + k, 1.2)}"/>`).join('');
      const t = TOPS[p];
      const facets = `<path d="M50 ${t}L26 60M50 ${t}L74 60M50 ${t}L38 93M50 ${t}L62 93M26 60L50 93L74 60" fill="none" stroke="#fff" stroke-opacity="${w ? 0.5 : 0.3}" stroke-width=".7"/>`;
      return svg(clip(p), `<g clip-path="url(#c)">${stripes}${facets}</g><g fill="none" stroke="${w ? pal.deep : pal.glow}" stroke-width="1.6" stroke-linejoin="round">${silhouette(p)}</g>${details(p, w ? pal.deep : pal.glow, 1.2)}${faceMarks(p, w ? pal.deep : pal.core, 1.4)}<path d="M64 ${t + 8}l1.2 3 3 1.2-3 1.2-1.2 3-1.2-3-3-1.2 3-1.2z" fill="#fff" opacity="${w ? 0.9 : 0.7}"/>`);
    },
  },
  stained: {
    name: 'Stained glass',
    draw(p, pal) {
      const w = pal.side === 'w';
      const s = SHAPES[p];
      const ys = [...new Set([TOPS[p], ...(s.lines || []).map((x) => x[1]), 93])].sort((a, b) => a - b);
      const L = w ? pal.l - 0.04 : Math.max(0.4, pal.l + 0.08);
      const tints = [0, 28, -30, 55, -12, 80].map((dh, i) => pal.spin(L + (i % 2 ? 0.05 : -0.03), dh, w ? 1.6 : 2.2));
      let panes = '';
      for (let i = 0; i < ys.length - 1; i++) {
        panes += `<rect x="0" y="${ys[i]}" width="50" height="${ys[i + 1] - ys[i]}" fill="${tints[(i * 2) % tints.length]}"/><rect x="50" y="${ys[i]}" width="50" height="${ys[i + 1] - ys[i]}" fill="${tints[(i * 2 + 1) % tints.length]}"/>`;
      }
      const lead = pal.at(0.16, 0.3);
      return svg(clip(p), `<g clip-path="url(#c)">${panes}<path d="M50 0V100${ys.map((y) => `M0 ${y}H100`).join('')}" stroke="${lead}" stroke-width="1.8"/><rect x="28" y="${TOPS[p]}" width="6" height="${92 - TOPS[p]}" fill="#fff" opacity=".22"/></g><g fill="none" stroke="${lead}" stroke-width="2.6" stroke-linejoin="round">${silhouette(p)}</g>${s.cut ? `<path d="${s.cut}" stroke="${lead}" stroke-width="1.8" clip-path="url(#c)"/>` : ''}${faceMarks(p, lead, 1.8)}`);
    },
  },
  contour: {
    name: 'Contour',
    draw(p, pal) {
      const w = pal.side === 'w';
      let rings = '';
      for (let y = TOPS[p] + 2; y < 93; y += 3.1) rings += `M0 ${y.toFixed(1)}H100`;
      return svg(`${clip(p)}<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="26" y1="0" x2="74" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="${w ? 0.25 : 0.12}"/><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${w ? 0.2 : 0.35}"/></linearGradient>`,
        `<g fill="${pal.base}">${silhouette(p)}</g><path d="${rings}" stroke="${w ? pal.lo : pal.hi}" stroke-width=".9" clip-path="url(#c)"/><rect width="100" height="100" fill="url(#g)" clip-path="url(#c)"/><g fill="none" stroke="${pal.ink}" stroke-width="2" stroke-linejoin="round">${silhouette(p)}</g>${details(p, pal.detail, 1.8)}${faceMarks(p, pal.detail, 1.6)}`);
    },
  },
  newsprint: {
    name: 'Newsprint',
    suggest: { w: '#f5f0e2', b: '#1f2024' },
    draw(p, pal) {
      const w = pal.side === 'w';
      const ink = pal.at(0.16, 0.3);
      const dot = w ? ink : pal.at(0.86, 0.3);
      return svg(`${clip(p)}<pattern id="d" width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx="1.6" cy="1.6" r="${w ? 0.75 : 0.7}" fill="${dot}"/></pattern><linearGradient id="m" gradientUnits="userSpaceOnUse" x1="${w ? 40 : 60}" y1="0" x2="${w ? 74 : 26}" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient><mask id="k"><rect width="100" height="100" fill="url(#m)"/></mask>`,
        `<g fill="${pal.base}">${silhouette(p)}</g><rect width="100" height="100" fill="url(#d)" mask="url(#k)" clip-path="url(#c)"/><g fill="none" stroke="${ink}" stroke-width="3.1" stroke-linejoin="round">${silhouette(p)}</g>${details(p, w ? ink : dot, 2.1)}${faceMarks(p, w ? ink : dot, 2)}`);
    },
  },
  sketch: {
    name: 'Sketch',
    draw(p, pal) {
      const w = pal.side === 'w';
      const lead = pal.at(0.22, 0.3);
      const hatch = w ? '' : `<pattern id="h" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><path d="M0 1.5H3" stroke="${pal.at(pal.l - 0.1, 0.6)}" stroke-width="1.1"/></pattern>`;
      const f = (seed) => `<filter id="f${seed}" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".09" numOctaves="2" seed="${seed}"/><feDisplacementMap in="SourceGraphic" scale="2.2"/></filter>`;
      return svg(`${clip(p)}${hatch}${f(2)}${f(9)}`,
        `<g fill="${pal.base}">${silhouette(p)}</g>${w ? '' : '<rect width="100" height="100" fill="url(#h)" clip-path="url(#c)"/>'}<g fill="none" stroke="${w ? lead : pal.at(0.08, 0.3)}" stroke-width="1.5" stroke-linejoin="round" filter="url(#f2)">${silhouette(p)}</g><g fill="none" stroke="${w ? lead : pal.at(0.08, 0.3)}" stroke-width=".9" stroke-opacity=".7" stroke-linejoin="round" filter="url(#f9)" transform="translate(.6 .4)">${silhouette(p)}</g><g filter="url(#f2)">${details(p, w ? lead : pal.detail, 1.3)}${faceMarks(p, w ? lead : pal.detail, 1.4)}</g>`);
    },
  },
  pixel: {
    name: '8-bit',
    draw(p, pal) {
      const rows = PIXELS[p], n = 16, size = 100 / n;
      const w = pal.side === 'w';
      const ink = w ? pal.at(0.22, 0.6) : pal.at(0.08, 0.5);
      const at = (i, j) => rows[j]?.[i] === 'x';
      let out = '';
      const px = (i, j, col) => { out += `<rect x="${(i * size).toFixed(2)}" y="${(j * size).toFixed(2)}" width="${(size + 0.04).toFixed(2)}" height="${(size + 0.04).toFixed(2)}" fill="${col}"/>`; };
      for (let j = 0; j < n; j++) {
        const xs = [];
        for (let i = 0; i < n; i++) if (at(i, j)) xs.push(i);
        for (let i = 0; i < n; i++) {
          if (at(i, j)) {
            const col = xs.length >= 4 && i === xs[0] ? pal.hi : xs.length >= 4 && i === xs[xs.length - 1] ? pal.lo : pal.base;
            px(i, j, col);
          } else if ([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]].some(([dx, dy]) => at(i + dx, j + dy))) px(i, j, ink);
        }
      }
      return svg('', `<g shape-rendering="crispEdges" transform="translate(5 4.5) scale(.9)">${out}</g>`);
    },
  },
  led: {
    name: 'LED',
    suggest: { w: '#fff1b8', b: '#0f2a33' },
    draw(p, pal) {
      const n = 17, size = 100 / n, on = cells(p, n);
      const w = pal.side === 'w';
      let dots = '';
      for (const k of on) {
        const i = k % n, j = (k - i) / n;
        const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => !on.has((j + dy) * n + i + dx));
        if (w || edge) dots += `<circle cx="${((i + 0.5) * size).toFixed(2)}" cy="${((j + 0.5) * size).toFixed(2)}" r="${w ? 2 : 1.9}"/>`;
      }
      const plate = w ? `<g fill="${pal.at(pal.l - 0.12, 0.9)}" stroke="${pal.at(pal.l - 0.52, 0.6)}" stroke-width="1.7" stroke-linejoin="round">${silhouette(p)}</g>` : `<g fill="${pal.base}" stroke="${pal.at(pal.l + 0.1)}" stroke-width=".8" stroke-linejoin="round">${silhouette(p)}</g>`;
      const lit = w ? pal.at(Math.min(1, pal.l + 0.1), 1.3) : pal.glow;
      return svg(`${clip(p)}<filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.5"/></filter>`,
        `${plate}<g clip-path="url(#c)"><g fill="${lit}" filter="url(#b)" opacity="${w ? 0.7 : 0.9}">${dots}</g><g fill="${lit}">${dots}</g><g fill="${w ? '#fff' : pal.core}" transform="translate(-.5 -.5)" opacity=".6">${dots.replaceAll(/r="[\d.]+"/g, 'r=".75"')}</g></g>`);
    },
  },

};

export const PIECE_STYLES = Object.entries(STYLES).map(([id, s]) => ({ id, name: s.name, suggest: s.suggest || null }));

const cache = new Map();
export function pieceSvg(p, look) {
  const side = p === p.toUpperCase() ? 'w' : 'b';
  const style = STYLES[look?.set] ? look.set : 'standard';
  const pal = palette(look?.color || DEFAULT_COLOR[side], side);
  return STYLES[style].draw(p.toUpperCase(), pal);
}

export function pieceSrc(p, look) {
  const side = p === p.toUpperCase() ? 'w' : 'b';
  const key = `${p}|${look?.set}|${fitSide(look?.color || DEFAULT_COLOR[side], side)}`;
  let url = cache.get(key);
  if (!url) {
    const s = pieceSvg(p, look);
    url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s).replace(/['()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    if (cache.size > 600) cache.clear();
    cache.set(key, url);
  }
  return url;
}

const KEY = 'retrograde.looks.v1';
const DEFAULTS = { set: 'standard', white: DEFAULT_COLOR.w, black: DEFAULT_COLOR.b, board: 'slate', oppLooks: true };
const subs = new Set();

function read() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return {
      set: STYLES[raw.set] ? raw.set : DEFAULTS.set,
      white: fitSide(raw.white || DEFAULTS.white, 'w'),
      black: fitSide(raw.black || DEFAULTS.black, 'b'),
      board: typeof raw.board === 'string' ? raw.board : null,
      oppLooks: raw.oppLooks !== false,
    };
  } catch {
    return { ...DEFAULTS, board: null };
  }
}

let prefs = read();

export function lookPrefs() { return prefs; }
export function myLook(side) { return { set: prefs.set, color: side === 'w' ? prefs.white : prefs.black }; }
export function myLooks() { return { w: myLook('w'), b: myLook('b') }; }

export function setLookPrefs(patch) {
  const next = { ...prefs, ...patch };
  next.set = STYLES[next.set] ? next.set : DEFAULTS.set;
  next.white = fitSide(next.white, 'w');
  next.black = fitSide(next.black, 'b');
  prefs = next;
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch {}
  for (const f of subs) f(prefs);
}

export function onLooks(f) { subs.add(f); return () => subs.delete(f); }

export function cleanLook(raw, side) {
  if (!raw || typeof raw !== 'object') return { set: 'standard', color: DEFAULT_COLOR[side] };
  return { set: STYLES[raw.set] ? raw.set : 'standard', color: fitSide(String(raw.color || ''), side) };
}
