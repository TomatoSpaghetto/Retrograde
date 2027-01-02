import { WebSocketServer } from 'ws';
import { createHash } from 'node:crypto';

const P = 2n ** 256n - 0x1000003d1n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => ((a % m) + m) % m;
function pow(b, e, m = P) { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; }
const inv = (a) => pow(a, P - 2n);
function add(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a[0] === b[0] && a[1] !== b[1]) return null;
  const l = a[0] === b[0] ? mod(3n * a[0] * a[0] * inv(2n * a[1])) : mod((b[1] - a[1]) * inv(b[0] - a[0]));
  const x = mod(l * l - a[0] - b[0]);
  return [x, mod(l * (a[0] - x) - a[1])];
}
function mul(pt, k) { let r = null; while (k > 0n) { if (k & 1n) r = add(r, pt); pt = add(pt, pt); k >>= 1n; } return r; }
function liftX(x) {
  if (x >= P) return null;
  const c = mod(x ** 3n + 7n);
  const y = pow(c, (P + 1n) / 4n);
  if (mod(y * y) !== c) return null;
  return [x, y & 1n ? P - y : y];
}
const big = (buf) => BigInt('0x' + Buffer.from(buf).toString('hex'));
const sha = (b) => createHash('sha256').update(b).digest();
function tagged(tag, msg) { const t = sha(Buffer.from(tag)); return sha(Buffer.concat([t, t, msg])); }
export function schnorrVerify(pkHex, msgHex, sigHex) {
  const pk = Buffer.from(pkHex, 'hex'), msg = Buffer.from(msgHex, 'hex'), sig = Buffer.from(sigHex, 'hex');
  if (pk.length !== 32 || sig.length !== 64) return false;
  const Pt = liftX(big(pk));
  const r = big(sig.subarray(0, 32)), s = big(sig.subarray(32));
  if (!Pt || r >= P || s >= N) return false;
  const e = mod(big(tagged('BIP0340/challenge', Buffer.concat([sig.subarray(0, 32), pk, msg]))), N);
  const R = add(mul(G, s), mul([Pt[0], P - Pt[1]], e));
  return !!R && (R[1] & 1n) === 0n && R[0] === r;
}

function matches(f, ev) {
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.since && ev.created_at < f.since) return false;
  if (f.until && ev.created_at > f.until) return false;
  for (const [k, v] of Object.entries(f)) {
    if (k[0] !== '#' || !Array.isArray(v)) continue;
    const name = k.slice(1);
    if (!ev.tags.some((t) => t[0] === name && v.includes(t[1]))) return false;
  }
  return true;
}

export function startRelay({ port, drop = 0, delay = 0, log = false, seed = 7 } = {}) {
  const wss = new WebSocketServer({ port });
  let st = seed >>> 0;
  const rand = () => { st = (st + 0x6d2b79f5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const stats = { events: 0, bad: 0, delivered: 0, dropped: 0 };
  const clients = new Set();
  let holding = null;
  const held = [];
  const deliver = (o, out) => { if (delay) setTimeout(() => { try { o.ws.send(out); } catch {} }, delay); else try { o.ws.send(out); } catch {} };
  wss.on('connection', (ws) => {
    const c = { ws, subs: new Map() };
    clients.add(c);
    ws.on('close', () => clients.delete(c));
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (msg[0] === 'REQ') { c.subs.set(msg[1], msg.slice(2)); ws.send(JSON.stringify(['EOSE', msg[1]])); }
      else if (msg[0] === 'CLOSE') c.subs.delete(msg[1]);
      else if (msg[0] === 'EVENT') {
        const ev = msg[1];
        stats.events++;
        const id = createHash('sha256').update(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content])).digest('hex');
        const ok = id === ev.id && schnorrVerify(ev.pubkey, ev.id, ev.sig);
        ws.send(JSON.stringify(['OK', ev.id, ok, ok ? '' : 'invalid: bad signature or id']));
        if (!ok) { stats.bad++; if (log) console.log('bad event', ev.kind); return; }
        for (const o of clients) for (const [sid, filters] of o.subs) {
          if (!filters.some((f) => matches(f, ev))) continue;
          if (drop && rand() < drop) { stats.dropped++; continue; }
          const out = JSON.stringify(['EVENT', sid, ev]);
          if (holding && holding(ev)) { held.push([o, out]); continue; }
          stats.delivered++;
          deliver(o, out);
        }
      }
    });
  });
  return {
    stats,
    kick() { for (const c of clients) c.ws.terminate(); },
    hold(pred) { holding = pred; },
    release() { holding = null; for (const [o, out] of held.splice(0)) { stats.delivered++; deliver(o, out); } },
    close: () => new Promise((r) => { for (const c of clients) c.ws.terminate(); wss.close(r); }),
  };
}

if (process.argv[1]?.endsWith('relay.mjs')) {
  const port = +(process.argv[2] || 8799);
  startRelay({ port, log: true });
  console.log('relay on', port);
}
