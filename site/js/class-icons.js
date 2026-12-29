import { CLASSES } from './classify.js';

export const CLASS_COLOR = {
  brilliant: '#1aa99b',
  great: '#4f86d1',
  tricky: '#9a6fd1',
  best: '#5fa33f',
  excellent: '#80b542',
  good: '#8ba477',
  book: '#a3825b',
  forced: '#878d96',
  inaccuracy: '#e2ae2f',
  mistake: '#e5822f',
  miss: '#e05f5f',
  blunder: '#cf3838',
};

const word = (t, size = 10.5) =>
  `<text x="10" y="10.4" text-anchor="middle" dominant-baseline="central" font-family="Inter,system-ui,sans-serif" font-weight="800" font-size="${size}" letter-spacing="-0.6" fill="#fff">${t}</text>`;

function starPath() {
  const pts = [];
  for (let k = 0; k < 10; k++) {
    const r = k % 2 ? 2.7 : 6.1;
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    pts.push(`${(10 + r * Math.cos(a)).toFixed(2)},${(10.3 + r * Math.sin(a)).toFixed(2)}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="#fff" stroke="#fff" stroke-width="0.8" stroke-linejoin="round"/>`;
}

const GLYPH = {
  brilliant: word('!!', 10),
  great: word('!', 11.5),
  tricky: word('!?', 9.5),
  best: starPath(),
  excellent: '<path d="M5.4 10.3l3 3 6.2-6.5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>',
  good: '<path d="M6.2 10.5l2.5 2.5 5.1-5.3" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  book: '<path d="M4.6 6.4c1.9-.7 3.8-.5 5.4.8 1.6-1.3 3.5-1.5 5.4-.8v7.5c-1.9-.7-3.8-.5-5.4.8-1.6-1.3-3.5-1.5-5.4-.8z" fill="#fff"/><path d="M10 7.3v7.4" stroke="#a3825b" stroke-width="1"/>',
  forced: '<path d="M5.4 10h8.4M10.6 6.6l3.4 3.4-3.4 3.4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  inaccuracy: word('?!', 9.5),
  mistake: word('?', 11.5),
  miss: '<path d="M6.9 6.9l6.2 6.2M13.1 6.9l-6.2 6.2" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>',
  blunder: word('??', 9.5),
};

export function iconInner(kind) {
  const c = CLASS_COLOR[kind];
  if (!c) return '';
  return `<circle cx="10" cy="10" r="9.3" fill="${c}"/>${GLYPH[kind] || ''}`;
}

export function classIcon(kind, size = 18) {
  const c = CLASS_COLOR[kind];
  if (!c) return '';
  const name = CLASSES[kind]?.name || kind;
  return `<svg class="cls-icon" viewBox="0 0 20 20" width="${size}" height="${size}" role="img" aria-label="${name}"><title>${name}</title>${iconInner(kind)}</svg>`;
}
