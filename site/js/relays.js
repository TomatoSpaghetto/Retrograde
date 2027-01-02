export const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://nostr.mom',
  'wss://relay.snort.social',
  'wss://offchain.pub',
  'wss://nostr.data.haus',
  'wss://relay.nostr.net',
];

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const randomHex = (n) => toHex(crypto.getRandomValues(new Uint8Array(n)));

export async function sha256hex(s) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

export function cleanRelayList(text) {
  const out = [];
  for (const raw of String(text || '').split(/[\s,]+/)) {
    const u = raw.trim();
    if (!u) continue;
    try {
      const url = new URL(u);
      if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname))) continue;
      const s = url.toString().replace(/\/$/, '');
      if (!out.includes(s)) out.push(s);
    } catch {}
  }
  return out.slice(0, 16);
}

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

export function makeKeys(W, sk = null) {
  for (let i = 0; i < 4; i++) {
    const s = sk || randomHex(32);
    const pk = W.key_public(s);
    if (pk) return { sk: s, pk };
    sk = null;
  }
  throw new Error('Could not make a key.');
}

export async function makeEvent(W, keys, kind, tags, content) {
  const created_at = Math.floor(Date.now() / 1000);
  const id = await sha256hex(JSON.stringify([0, keys.pk, created_at, kind, tags, content]));
  const sig = W.key_sign(keys.sk, id, randomHex(32));
  if (!sig) throw new Error('Could not sign a message.');
  return { id, pubkey: keys.pk, created_at, kind, tags, content, sig };
}

export async function checkEvent(W, ev) {
  if (!ev || typeof ev !== 'object') return false;
  const { id, pubkey, created_at, kind, tags, content, sig } = ev;
  if (!HEX64.test(id || '') || !HEX64.test(pubkey || '') || !HEX128.test(sig || '')) return false;
  if (!Number.isInteger(created_at) || !Number.isInteger(kind) || !Array.isArray(tags) || typeof content !== 'string') return false;
  if (content.length > 16000 || tags.length > 20 || tags.some((t) => !Array.isArray(t) || t.some((x) => typeof x !== 'string'))) return false;
  if (Math.abs(created_at - Date.now() / 1000) > 600) return false;
  const want = await sha256hex(JSON.stringify([0, pubkey, created_at, kind, tags, content]));
  return want === id && W.key_verify(pubkey, id, sig);
}

export function makePool({ W, urls, onEvent, onStatus = () => {}, WS = globalThis.WebSocket }) {
  const relays = new Map();
  const subs = new Map();
  const seen = new Map();
  const bad = new Set();
  let closed = false;

  const status = () => {
    let open = 0;
    for (const r of relays.values()) if (r.open) open++;
    return { total: relays.size, open, urls: [...relays.values()].map((r) => ({ url: r.url, open: r.open, error: r.error || '' })) };
  };
  const report = () => onStatus(status());

  function connect(r) {
    if (closed) return;
    let ws;
    try { ws = new WS(r.url); } catch (e) { r.error = 'could not connect'; retry(r); return; }
    r.ws = ws;
    const timer = setTimeout(() => { if (!r.open) { try { ws.close(); } catch {} } }, 8000);
    ws.onopen = () => {
      clearTimeout(timer);
      r.open = true;
      r.error = '';
      r.backoff = 1000;
      for (const [id, filters] of subs) send(r, ['REQ', id, ...filters]);
      const fresh = r.queue.filter((e) => Date.now() / 1000 - e.created_at < 60);
      r.queue = [];
      for (const e of fresh) send(r, ['EVENT', e]);
      report();
    };
    ws.onmessage = (m) => handle(r, m.data);
    ws.onerror = () => { r.error = 'connection error'; };
    ws.onclose = () => {
      clearTimeout(timer);
      const was = r.open;
      r.open = false;
      r.ws = null;
      if (was) report();
      retry(r);
    };
  }

  function retry(r) {
    if (closed) return;
    clearTimeout(r.retry);
    r.retry = setTimeout(() => connect(r), r.backoff + Math.random() * 500);
    r.backoff = Math.min(30000, r.backoff * 2);
  }

  function send(r, msg) {
    if (!r.open || !r.ws) return false;
    try { r.ws.send(JSON.stringify(msg)); return true; } catch { return false; }
  }

  async function handle(r, data) {
    if (typeof data !== 'string' || data.length > 70000) return;
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!Array.isArray(msg)) return;
    if (msg[0] === 'EVENT' && subs.has(msg[1])) {
      const ev = msg[2];
      if (!ev || typeof ev.id !== 'string' || typeof ev.sig !== 'string' || seen.has(ev.id)) return;
      const key = ev.id + ev.sig;
      if (bad.has(key)) return;
      if (!(await checkEvent(W, ev))) {
        bad.add(key);
        if (bad.size > 2000) bad.clear();
        return;
      }
      if (seen.has(ev.id) || closed) return;
      seen.set(ev.id, Date.now());
      if (seen.size > 3000) for (const k of [...seen.keys()].slice(0, 1000)) seen.delete(k);
      onEvent(ev, msg[1], r.url);
    } else if (msg[0] === 'CLOSED' && subs.has(msg[1])) {
      setTimeout(() => { if (subs.has(msg[1])) send(r, ['REQ', msg[1], ...subs.get(msg[1])]); }, 5000);
    } else if (msg[0] === 'OK' && msg[2] === false) {
      r.error = String(msg[3] || 'rejected').slice(0, 80);
    }
  }

  for (const url of urls) {
    const r = { url, ws: null, open: false, backoff: 1000, retry: 0, queue: [], error: '' };
    relays.set(url, r);
    connect(r);
  }

  return {
    status,
    subscribe(id, filters) {
      subs.set(id, filters);
      for (const r of relays.values()) send(r, ['REQ', id, ...filters]);
    },
    unsubscribe(id) {
      if (!subs.delete(id)) return;
      for (const r of relays.values()) send(r, ['CLOSE', id]);
    },
    wake() {
      for (const r of relays.values()) {
        if (r.open || r.ws || closed) continue;
        clearTimeout(r.retry);
        r.backoff = 1000;
        connect(r);
      }
    },
    publish(ev) {
      let n = 0;
      seen.set(ev.id, Date.now());
      for (const r of relays.values()) {
        if (send(r, ['EVENT', ev])) n++;
        else { r.queue.push(ev); if (r.queue.length > 30) r.queue.shift(); }
      }
      return n;
    },
    close() {
      closed = true;
      for (const r of relays.values()) {
        clearTimeout(r.retry);
        try { r.ws?.close(); } catch {}
      }
      relays.clear();
      subs.clear();
    },
  };
}

async function aesKey(sharedHex) {
  const raw = new Uint8Array(sharedHex.match(/../g).map((h) => parseInt(h, 16)));
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('retrograde-online-v1'), info: enc.encode('game') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function makeSealer(W, keys) {
  const cache = new Map();
  const keyFor = (pk) => {
    if (!cache.has(pk)) {
      if (cache.size > 300) cache.clear();
      const sh = W.key_shared(keys.sk, pk);
      cache.set(pk, sh ? aesKey(sh) : Promise.reject(new Error('bad key')));
    }
    return cache.get(pk);
  };
  return {
    async seal(pk, obj) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFor(pk), enc.encode(JSON.stringify(obj))));
      const out = new Uint8Array(12 + ct.length);
      out.set(iv);
      out.set(ct, 12);
      return b64(out);
    },
    async open(pk, text) {
      try {
        const all = unb64(text);
        if (all.length < 29) return null;
        const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, await keyFor(pk), all.slice(12));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch {
        return null;
      }
    },
  };
}
