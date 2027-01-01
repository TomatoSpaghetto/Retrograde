import { MOVES, CONV_POLICY_MAP } from './maia-tables.js';

export const MAIA_LEVELS = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900];
const URLS = (elo) => [
  `https://cdn.jsdelivr.net/gh/CSSLab/maia-chess@master/maia_weights/maia-${elo}.pb.gz`,
  `https://raw.githubusercontent.com/CSSLab/maia-chess/master/maia_weights/maia-${elo}.pb.gz`,
];
const MOVE_INDEX = new Map(MOVES.map((m, i) => [m, i]));
const nets = new Map();

function fields(bytes) {
  const out = new Map();
  let i = 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const varint = () => {
    let x = 0, s = 0, c;
    do { c = bytes[i++]; x += (c & 0x7f) * 2 ** s; s += 7; } while (c >= 0x80);
    return x;
  };
  while (i < bytes.length) {
    const key = varint();
    const f = Math.floor(key / 8), w = key & 7;
    let v;
    if (w === 0) v = varint();
    else if (w === 2) { const n = varint(); v = bytes.subarray(i, i + n); i += n; }
    else if (w === 5) { v = dv.getFloat32(i, true); i += 4; }
    else if (w === 1) { v = dv.getFloat64(i, true); i += 8; }
    else throw new Error('bad weights file');
    if (!out.has(f)) out.set(f, []);
    out.get(f).push(v);
  }
  return out;
}
const one = (m, f) => m.get(f)?.[0];

function halfToFloat(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

function layer(bytes, defaultEncoding) {
  if (!bytes) return null;
  const m = fields(bytes);
  const min = one(m, 1) ?? 0, max = one(m, 2) ?? 0;
  const p = one(m, 3);
  if (!p) return new Float32Array(0);
  const enc = one(m, 4) ?? defaultEncoding;
  const n = p.length >> 1;
  const out = new Float32Array(n);
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  for (let k = 0; k < n; k++) {
    const u = dv.getUint16(2 * k, true);
    out[k] = enc === 2 ? halfToFloat(u) : min + (max - min) * (u / 65535);
  }
  return out;
}

function convBlock(bytes, enc) {
  const m = fields(bytes);
  const w = layer(one(m, 1), enc);
  let b = layer(one(m, 2), enc);
  const means = layer(one(m, 3), enc), vars = layer(one(m, 4), enc);
  let gammas = layer(one(m, 5), enc), betas = layer(one(m, 6), enc);
  const outN = (b && b.length) || (means && means.length);
  if (!b || !b.length) b = new Float32Array(outN);
  if (means && means.length) {
    if (!gammas || !gammas.length) gammas = new Float32Array(outN).fill(1);
    if (!betas || !betas.length) betas = new Float32Array(outN);
    const per = w.length / outN;
    for (let o = 0; o < outN; o++) {
      const g = gammas[o] / Math.sqrt(vars[o] + 1e-5);
      for (let c = 0; c < per; c++) w[o * per + c] *= g;
      b[o] = -g * (means[o] - b[o]) + betas[o];
    }
  }
  return { w, b, out: outN, in: w.length / outN / 9 };
}

function parseNet(raw) {
  const net = fields(raw);
  const format = one(net, 4) ? fields(one(net, 4)) : new Map();
  const enc = one(format, 1) ?? 1;
  const nf = one(format, 2) ? fields(one(format, 2)) : new Map();
  if ((one(nf, 4) ?? 1) !== 2) throw new Error('this Maia network has a policy head this player does not read');
  const W = fields(one(net, 10));
  const res = (W.get(2) || []).map((r) => {
    const m = fields(r);
    const se = one(m, 3) ? fields(one(m, 3)) : null;
    return {
      c1: convBlock(one(m, 1), enc), c2: convBlock(one(m, 2), enc),
      se: se && { w1: layer(one(se, 1), enc), b1: layer(one(se, 2), enc), w2: layer(one(se, 3), enc), b2: layer(one(se, 4), enc) },
    };
  });
  return { input: convBlock(one(W, 1), enc), res, pol1: convBlock(one(W, 11), enc), pol: convBlock(one(W, 3), enc) };
}

async function gunzip(buf) {
  const ds = new DecompressionStream('gzip');
  const out = new Response(new Blob([buf]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}

export function loadMaia(elo, { signal } = {}) {
  if (!nets.has(elo)) {
    nets.set(elo, (async () => {
      let last;
      for (const url of URLS(elo)) {
        const ctl = new AbortController();
        const stop = () => ctl.abort();
        signal?.addEventListener('abort', stop);
        const timer = setTimeout(() => ctl.abort(), 45000);
        try {
          const r = await fetch(url, { signal: ctl.signal });
          if (!r.ok) { last = new Error(`${new URL(url).hostname} answered ${r.status}`); continue; }
          return parseNet(await gunzip(await r.arrayBuffer()));
        } catch (err) {
          if (signal?.aborted) throw err;
          last = err?.name === 'AbortError' ? new Error(`${new URL(url).hostname} didn't answer in time`) : err;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', stop);
        }
      }
      throw new Error(`Couldn't download the Maia ${elo} network (${last?.message || 'no answer'}).`);
    })());
    nets.get(elo).catch(() => nets.delete(elo));
  }
  return nets.get(elo);
}

export async function maiaFromBytes(buf) { return parseNet(await gunzip(buf)); }

function conv3(x, inN, blk, relu) {
  const { w, b, out } = blk;
  const pad = new Float32Array(inN * 100);
  for (let c = 0; c < inN; c++) for (let y = 0; y < 8; y++) for (let xx = 0; xx < 8; xx++) pad[c * 100 + (y + 1) * 10 + xx + 1] = x[c * 64 + y * 8 + xx];
  const res = new Float32Array(out * 64);
  for (let o = 0; o < out; o++) {
    const acc = res.subarray(o * 64, o * 64 + 64);
    for (let c = 0; c < inN; c++) {
      const base = (o * inN + c) * 9;
      const src = c * 100;
      for (let ky = 0; ky < 3; ky++) {
        for (let kx = 0; kx < 3; kx++) {
          const wt = w[base + ky * 3 + kx];
          if (wt === 0) continue;
          const off = src + ky * 10 + kx;
          for (let y = 0; y < 8; y++) {
            const row = off + y * 10, dst = y * 8;
            acc[dst] += wt * pad[row]; acc[dst + 1] += wt * pad[row + 1]; acc[dst + 2] += wt * pad[row + 2]; acc[dst + 3] += wt * pad[row + 3];
            acc[dst + 4] += wt * pad[row + 4]; acc[dst + 5] += wt * pad[row + 5]; acc[dst + 6] += wt * pad[row + 6]; acc[dst + 7] += wt * pad[row + 7];
          }
        }
      }
    }
    const bias = b[o];
    for (let k = 0; k < 64; k++) { const v = acc[k] + bias; acc[k] = relu && v < 0 ? 0 : v; }
  }
  return res;
}

function forward(net, planes) {
  let h = conv3(planes, 112, net.input, true);
  const C = net.input.out;
  for (const r of net.res) {
    const t = conv3(h, C, r.c1, true);
    const u = conv3(t, C, r.c2, false);
    if (r.se) {
      const pool = new Float32Array(C);
      for (let c = 0; c < C; c++) { let s = 0; for (let k = 0; k < 64; k++) s += u[c * 64 + k]; pool[c] = s / 64; }
      const n1 = r.se.b1.length;
      const f1 = new Float32Array(n1);
      for (let j = 0; j < n1; j++) { let s = r.se.b1[j]; for (let c = 0; c < C; c++) s += r.se.w1[j * C + c] * pool[c]; f1[j] = s > 0 ? s : 0; }
      const f2 = new Float32Array(2 * C);
      for (let j = 0; j < 2 * C; j++) { let s = r.se.b2[j]; for (let k = 0; k < n1; k++) s += r.se.w2[j * n1 + k] * f1[k]; f2[j] = s; }
      for (let c = 0; c < C; c++) {
        const g = 1 / (1 + Math.exp(-f2[c])), be = f2[C + c];
        for (let k = 0; k < 64; k++) { const v = g * u[c * 64 + k] + be + h[c * 64 + k]; u[c * 64 + k] = v > 0 ? v : 0; }
      }
    } else {
      for (let k = 0; k < u.length; k++) { const v = u[k] + h[k]; u[k] = v > 0 ? v : 0; }
    }
    h = u;
  }
  const p1 = conv3(h, C, net.pol1, true);
  const p = conv3(p1, C, net.pol, false);
  const logits = new Float32Array(1858).fill(-Infinity);
  for (let i = 0; i < CONV_POLICY_MAP.length; i++) { const j = CONV_POLICY_MAP[i]; if (j >= 0) logits[j] = p[i]; }
  return logits;
}

const PIECE_PLANE = { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 };
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const posKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

function boardPlanes(planes, base, fen, us, flip) {
  const rows = fen.split(' ')[0].split('/');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r]) {
      if (/\d/.test(ch)) { f += +ch; continue; }
      const rank = 7 - r;
      const sq = (flip ? 7 - rank : rank) * 8 + f;
      const white = ch === ch.toUpperCase();
      const ours = (white ? 'w' : 'b') === us;
      planes[(base + (ours ? 0 : 6) + PIECE_PLANE[ch.toLowerCase()]) * 64 + sq] = 1;
      f++;
    }
  }
}

export function encode(history) {
  const planes = new Float32Array(112 * 64);
  const cur = history[history.length - 1];
  const [, stm, castle = '-', , half = '0'] = cur.split(' ');
  const us = stm === 'b' ? 'b' : 'w';
  const flip = us === 'b';
  const fromStart = history[0].split(' ')[0] === START;
  const keys = history.map(posKey);
  for (let i = 0; i < 8; i++) {
    const idx = history.length - 1 - i;
    if (idx < 0 && fromStart) break;
    const k = Math.max(0, idx);
    boardPlanes(planes, i * 13, history[k], us, flip);
    if (keys.slice(0, k).includes(keys[k])) planes.fill(1, (i * 13 + 12) * 64, (i * 13 + 13) * 64);
  }
  const fill = (p, v) => planes.fill(v, p * 64, p * 64 + 64);
  const our = us === 'w' ? ['Q', 'K'] : ['q', 'k'];
  const their = us === 'w' ? ['q', 'k'] : ['Q', 'K'];
  if (castle.includes(our[0])) fill(104, 1);
  if (castle.includes(our[1])) fill(105, 1);
  if (castle.includes(their[0])) fill(106, 1);
  if (castle.includes(their[1])) fill(107, 1);
  if (us === 'b') fill(108, 1);
  fill(109, +half || 0);
  fill(111, 1);
  return planes;
}

function nnMove(u, fen, us) {
  let from = u.slice(0, 2), to = u.slice(2, 4), promo = u[4] || '';
  const placement = fen.split(' ')[0];
  const king = (() => {
    const rows = placement.split('/');
    const r = 8 - +from[1], f = from.charCodeAt(0) - 97;
    let file = 0;
    for (const ch of rows[r]) { if (/\d/.test(ch)) { file += +ch; continue; } if (file === f) return ch.toLowerCase() === 'k'; file++; }
    return false;
  })();
  if (king && Math.abs(to.charCodeAt(0) - from.charCodeAt(0)) === 2) to = (to[0] === 'g' ? 'h' : 'a') + to[1];
  if (us === 'b') { from = from[0] + (9 - +from[1]); to = to[0] + (9 - +to[1]); }
  if (promo === 'n') promo = '';
  return MOVE_INDEX.get(from + to + promo);
}

export async function maiaMove(elo, { history, legal, temperature = 0.5, signal } = {}) {
  const net = await loadMaia(elo, { signal });
  if (!legal.length) return { move: null, probs: [] };
  await new Promise((r) => setTimeout(r, 0));
  const fen = history[history.length - 1];
  const us = fen.split(' ')[1] === 'b' ? 'b' : 'w';
  const logits = forward(net, encode(history));
  const scored = legal.map((u) => ({ u, l: logits[nnMove(u, fen, us)] ?? -Infinity }));
  const max = Math.max(...scored.map((s) => s.l));
  let sum = 0;
  for (const s of scored) { s.e = Math.exp(s.l - max); sum += s.e; }
  const probs = scored.map((s) => ({ u: s.u, p: s.e / sum })).sort((a, b) => b.p - a.p);
  let move = probs[0].u;
  if (temperature > 0) {
    const pool = probs.filter((x) => x.p >= probs[0].p * 0.1);
    const ws = pool.map((x) => x.p ** (1 / temperature));
    let r = Math.random() * ws.reduce((a, b) => a + b, 0);
    for (let k = 0; k < pool.length; k++) { r -= ws[k]; if (r <= 0) { move = pool[k].u; break; } }
  }
  return { move, probs };
}

export function topMoves(net, history, legal, n = 5) {
  const fen = history[history.length - 1];
  const us = fen.split(' ')[1] === 'b' ? 'b' : 'w';
  const logits = forward(net, encode(history));
  const scored = legal.map((u) => ({ u, l: logits[nnMove(u, fen, us)] ?? -Infinity })).sort((a, b) => b.l - a.l);
  const max = scored[0].l;
  const sum = scored.reduce((a, s) => a + Math.exp(s.l - max), 0);
  return scored.slice(0, n).map((s) => ({ u: s.u, p: +(Math.exp(s.l - max) / sum).toFixed(3) }));
}
