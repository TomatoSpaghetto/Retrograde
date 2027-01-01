import { LOCAL_STOCKFISH } from './config.js';
const VENDOR = new URL('../vendor/stockfish/', import.meta.url).href;
const params = new URLSearchParams(location.search);
const LOCAL_CDN = params.get('cdn') === 'local' ? location.origin + '/_cdn/' : null;
const CDN = LOCAL_CDN || 'https://cdn.jsdelivr.net/npm/';
const ENGINE_URLS = LOCAL_CDN ? [LOCAL_CDN + 'stockfish@19.0.1/bin/stockfish-19-lite-single.js']
  : ['https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single.js', 'https://cdn.jsdelivr.net/npm/stockfish@19.0.1/bin/stockfish-19-lite-single.js'];
const WASM_SHA256 = 'ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de';

export const BUILDS = {
  lite: { label: 'Lite', single: 'stockfish-19-lite-single.js', multi: 'stockfish-19-lite.js', bytes: { single: 1845971, multi: 1697617 } },
  full: { label: 'Full NNUE', single: 'stockfish-19-single.js', multi: 'stockfish-19.js', bytes: { single: 99169054, multi: 99076105 } },
};

export const DEFAULT_PROFILE = { net: 'lite', threads: 1, hash: 32 };

const NAV = globalThis.navigator || {};
const UA = NAV.userAgent || '';
const PHONE = /iPhone|iPad|iPod|Android|Mobile|Silk|Kindle/i.test(UA) || (/Macintosh/.test(UA) && (NAV.maxTouchPoints || 0) > 1);
const GB = NAV.deviceMemory || (PHONE ? 3 : 8);
export const DEVICE = Object.freeze({
  phone: PHONE,
  memory: GB,
  budget: PHONE ? Math.min(700, Math.round(GB * 220)) : GB <= 2 ? 700 : GB <= 4 ? 1400 : 3200,
  cores: Math.max(1, NAV.hardwareConcurrency || 4),
});

export function engineCost(net, multi = false, threads = 1, hash = 32) {
  const full = net === 'full';
  return (full ? 360 : 60) + hash + (multi ? (full ? 45 : 10) * Math.max(0, threads - 1) : 0);
}

let lost = 0, beat = 0, beating = null;
function heartbeat() {
  if (beating) return;
  beat = performance.now();
  beating = setInterval(() => {
    const now = performance.now();
    if (now - beat > 4000) lost += now - beat - 1000;
    beat = now;
  }, 1000);
}

let lastActive = 0;
export function activeNow() {
  heartbeat();
  const now = performance.now();
  const gap = now - beat;
  lastActive = Math.max(lastActive, now - lost - (gap > 4000 ? gap - 1000 : 0));
  return lastActive;
}

export function activeTimeout(fn, ms) {
  const due = activeNow() + ms;
  let t = null, off = false;
  const tick = () => {
    if (off) return;
    const left = due - activeNow();
    if (left > 20) t = setTimeout(tick, Math.min(left, 1500));
    else { off = true; fn(); }
  };
  t = setTimeout(tick, Math.min(ms, 1500));
  return () => { off = true; clearTimeout(t); };
}

const TROUBLE_MS = 10 * 60000;
let trouble = null;
export function fullNetTrouble() {
  return trouble && performance.now() - trouble.at < TROUBLE_MS ? trouble.reason : null;
}
function noteTrouble(reason) {
  const fresh = !fullNetTrouble();
  trouble = { at: performance.now(), reason };
  return fresh;
}
export function clearFullNetTrouble() { trouble = null; }

export function whyFull(reason) {
  const r = String(reason || '');
  if (/memory|allocat|RangeError/i.test(r)) return 'not enough memory';
  if (/stall|download|fetch|network|cut short|reach/i.test(r)) return 'the download didn\'t finish';
  if (/start|answer/i.test(r)) return 'it didn\'t start';
  return r || 'unknown trouble';
}

export class NetError extends Error {
  constructor(reason) {
    super(`the full network couldn't start (${reason})`);
    this.net = 'full';
    this.reason = reason;
  }
}

const live = new Set();
const memoryIn = (skip) => { let s = 0; for (const e of live) if (e !== skip) s += e.cost || 0; return s; };
export function engineMemory() { return { used: memoryIn(null), budget: DEVICE.budget, engines: live.size }; }

function makeRoom(self, cost) {
  const need = () => memoryIn(self) + cost - DEVICE.budget;
  if (need() <= 0) return true;
  const others = [...live].filter((e) => e !== self).sort((a, b) => a.lastUsed - b.lastUsed);
  const idle = others.filter((e) => e.idle() && e.priority <= self.priority);
  const busy = others.filter((e) => !e.idle() && !e.strict && e.priority <= 1 && e.priority < self.priority);
  const spare = [...idle, ...busy];
  if (spare.reduce((a, e) => a + (e.cost || 0), 0) < need()) return false;
  for (const e of spare) {
    if (need() <= 0) break;
    e.terminate();
  }
  return need() <= 0;
}

export async function planSearch({ net = 'lite', count = 0, auto = 2, hash = 32 } = {}) {
  const a = await engineAvailability();
  let use = net === 'full' && a.full ? 'full' : 'lite';
  let why = net === 'full' && !a.full ? 'unavailable' : null;
  const t = use === 'full' ? fullNetTrouble() : null;
  if (t) { use = 'lite'; why = t; }
  const want = Math.max(1, Math.min(6, count || auto));
  const room = DEVICE.budget * 0.9;
  if (use === 'full' && engineCost('full', false, 1, hash) > room) { use = 'lite'; why = 'memory'; }
  let k = Math.max(1, Math.min(want, Math.floor(room / engineCost(use, false, 1, hash))));
  let threads = 1;
  if (use === 'full' && k < want && a.multi.full) {
    threads = Math.max(1, Math.min(4, DEVICE.cores - 1, Math.ceil(want / k)));
    while (threads > 1 && k * engineCost('full', true, threads, hash) > room) threads--;
  }
  return { net: use, k, threads, why };
}
const CDN_WORKER = `
const bytesUrl = ${JSON.stringify(CDN + 'stockfish-19-lite-wasm@19.0.1/stockfish-19-lite-single.wasm.js')};
const engineUrls = ${JSON.stringify(ENGINE_URLS)};
try { importScripts(bytesUrl); } catch (e) {
  postMessage('retrograde-error Stockfish could not be downloaded (' + bytesUrl.split('/')[2] + ' is unreachable).');
  throw e;
}
const raw = atob(self.STOCKFISH_19_LITE_SINGLE_WASM.base64);
const bin = new Uint8Array(raw.length);
for (let i = 0; i < raw.length; i++) bin[i] = raw.charCodeAt(i);
delete self.STOCKFISH_19_LITE_SINGLE_WASM;
const ok = crypto.subtle.digest('SHA-256', bin).then((h) =>
  [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('') === ${JSON.stringify(WASM_SHA256)});
self.fetch = async () => {
  if (!(await ok)) {
    postMessage('retrograde-error Stockfish download failed its integrity check, so it was not run.');
    throw new Error('integrity');
  }
  return new Response(bin, { headers: { 'Content-Type': 'application/wasm' } });
};
let loaded = false;
for (const u of engineUrls) {
  try { importScripts(u); loaded = true; break; } catch (e) {}
}
if (!loaded) postMessage('retrograde-error Stockfish could not be downloaded from the CDN.');
`;

let workerFactory = null;
let customFactory = false;

export function setEngineWorkerFactory(make) {
  workerFactory = Promise.resolve(make);
  customFactory = true;
}

function engineWorkerFactory() {
  if (!workerFactory) {
    workerFactory = (async () => {
      if (LOCAL_STOCKFISH && !LOCAL_CDN) return (b) => new Worker(VENDOR + b.file + (b.wasm ? '#' + encodeURIComponent(b.wasm) : ''));
      const url = URL.createObjectURL(new Blob([CDN_WORKER], { type: 'text/javascript' }));
      return () => new Worker(url);
    })();
  }
  return workerFactory;
}

const present = new Map();
function hasFile(name) {
  if (!present.has(name)) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const p = fetch(VENDOR + name, { method: 'HEAD', cache: 'no-store', signal: ctl.signal })
      .then((r) => ({ ok: r.ok, sure: r.ok || r.status === 404 }), () => ({ ok: false, sure: false }))
      .then((x) => { clearTimeout(timer); if (!x.sure) setTimeout(() => { if (present.get(name) === p) present.delete(name); }, 30000); return x.ok; });
    present.set(name, p);
  }
  return present.get(name);
}

let availability = null;
export function engineAvailability() {
  if (!availability) {
    availability = (async () => {
      const isolated = !!globalThis.crossOriginIsolated;
      const cores = Math.max(1, navigator.hardwareConcurrency || 4);
      if (customFactory || !LOCAL_STOCKFISH || LOCAL_CDN) return { local: false, full: false, multi: { lite: false, full: false }, isolated, cores };
      const [fullJs, fullWasm, liteMt, fullMt, fullMtWasm] = await Promise.all([
        hasFile(BUILDS.full.single), hasFile(BUILDS.full.single.replace(/\.js$/, '.wasm')),
        hasFile(BUILDS.lite.multi), hasFile(BUILDS.full.multi), hasFile(BUILDS.full.multi.replace(/\.js$/, '.wasm')),
      ]);
      if (![fullJs, fullWasm, liteMt, fullMt, fullMtWasm].every(Boolean)) setTimeout(() => { availability = null; }, 30000);
      return { local: true, full: fullJs && fullWasm, multi: { lite: isolated && liteMt, full: isolated && fullMt && fullMtWasm && fullJs && fullWasm }, isolated, cores };
    })();
  }
  return availability;
}

async function resolveBuild(profile, eng, gen) {
  const want = { ...DEFAULT_PROFILE, ...profile };
  const hash = want.hash || 32;
  if (customFactory) return { net: 'lite', multi: false, file: BUILDS.lite.single, threads: 1, fellBack: false, cost: engineCost('lite', false, 1, hash) };
  const a = await engineAvailability();
  let net = want.net === 'full' && a.full ? 'full' : 'lite';
  let why = want.net === 'full' && !a.full ? 'unavailable' : null;
  if (net === 'full' && fullNetTrouble()) {
    if (eng?.strict) throw new NetError(fullNetTrouble());
    net = 'lite';
    why = fullNetTrouble();
  }
  const shape = (n) => {
    const multi = a.multi[n] && (want.threads > 1 || n === 'full');
    const threads = multi ? Math.max(1, want.threads) : 1;
    return { net: n, multi, threads, file: BUILDS[n][multi ? 'multi' : 'single'], cost: engineCost(n, multi, threads, hash) };
  };
  let b = shape(net);
  const current = eng && (gen == null || gen === eng.gen);
  if (current && !makeRoom(eng, b.cost) && net === 'full' && !eng.strict && eng.priority < 3) {
    b = shape('lite');
    why = 'memory';
    makeRoom(eng, b.cost);
  }
  if (current) { eng.cost = b.cost; live.add(eng); }
  return { ...b, fellBack: b.net !== want.net, why };
}

const downloadSubs = new Set();
export function onEngineDownload(fn) { downloadSubs.add(fn); return () => downloadSubs.delete(fn); }
let lastFailure = 0;
const emitDownload = (p) => {
  if (p.failed) {
    if (performance.now() - lastFailure < 10000) return;
    lastFailure = performance.now();
  }
  for (const fn of downloadSubs) fn(p);
};

const NET_CACHE = 'retrograde-stockfish-net';
const nets = new Map();
const expectedBytes = (wasm) => {
  for (const b of Object.values(BUILDS)) {
    for (const kind of ['single', 'multi']) if (b[kind].replace(/\.js$/, '.wasm') === wasm) return b.bytes[kind];
  }
  return 0;
};

function fullNet(file) {
  const wasm = file.replace(/\.js$/, '.wasm');
  if (!nets.has(wasm)) nets.set(wasm, downloadNet(wasm).catch((err) => { nets.delete(wasm); throw err; }));
  return nets.get(wasm);
}

const STALL_MS = 20000;
let streamToCache = typeof TransformStream === 'function';

async function downloadNet(wasm) {
  const url = VENDOR + wasm;
  const expected = expectedBytes(wasm);
  let cache = null;
  try { cache = await caches.open(NET_CACHE); } catch {}
  const fromCache = async () => {
    if (!cache) return null;
    try {
      const hit = await cache.match(url);
      if (!hit) return null;
      const blob = await hit.blob();
      if (blob.size && blob.size === +hit.headers.get('x-net-size') && (!expected || blob.size === expected)) {
        return URL.createObjectURL(blob.type === 'application/wasm' ? blob : new Blob([blob], { type: 'application/wasm' }));
      }
      await cache.delete(url);
    } catch {}
    return null;
  };
  const hit = await fromCache();
  if (hit) return hit;
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await fetchNet(url, expected, cache, fromCache); } catch (err) {
      last = err;
      if (err?.fatal) break;
    }
  }
  throw last;
}

async function fetchNet(url, expected, cache, fromCache) {
  const ctl = new AbortController();
  let moved = activeNow(), stalled = false;
  const dog = setInterval(() => {
    if (activeNow() - moved > STALL_MS) { stalled = true; ctl.abort(); }
  }, 1000);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok || !res.body) throw Object.assign(new Error(`the download failed (${res.status})`), { fatal: res.status === 404 });
    const plain = !res.headers.get('content-encoding');
    const length = plain ? +res.headers.get('content-length') || 0 : 0;
    const total = expected || length;
    let loaded = 0, shown = 0;
    moved = activeNow();
    emitDownload({ net: 'full', loaded, total, percent: 0, done: false });
    const count = (chunk) => {
      loaded += chunk.byteLength;
      moved = activeNow();
      if (performance.now() - shown > 250) {
        shown = performance.now();
        emitDownload({ net: 'full', loaded, total, percent: total ? Math.min(1, loaded / total) : 0, done: false });
      }
    };
    let out = null;
    if (cache && total && streamToCache) {
      const body = res.body.pipeThrough(new TransformStream({ transform(chunk, c) { count(chunk); c.enqueue(chunk); } }));
      try {
        await cache.put(url, new Response(body, { headers: { 'Content-Type': 'application/wasm', 'x-net-size': String(total) } }));
      } catch (err) {
        if (!stalled && err?.name !== 'AbortError') streamToCache = false;
        throw err;
      }
      out = await fromCache();
      if (!out) throw new Error('the download was cut short');
    } else {
      const reader = res.body.getReader();
      const chunks = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        count(value);
      }
      if ((length && loaded !== length) || (expected && loaded !== expected)) throw new Error('the download was cut short');
      const blob = new Blob(chunks, { type: 'application/wasm' });
      chunks.length = 0;
      cache?.put(url, new Response(blob, { headers: { 'Content-Type': 'application/wasm', 'x-net-size': String(blob.size) } })).catch(() => {});
      out = URL.createObjectURL(blob);
    }
    emitDownload({ net: 'full', loaded, total: loaded, percent: 1, done: true });
    return out;
  } catch (err) {
    if (stalled) throw new Error('the download stalled');
    throw err;
  } finally {
    clearInterval(dog);
  }
}

function parseInfo(line, whiteToMove) {
  const t = line.split(' ');
  const info = {};
  for (let i = 1; i < t.length; i++) {
    const k = t[i];
    if (k === 'depth') info.depth = +t[++i];
    else if (k === 'seldepth') info.seldepth = +t[++i];
    else if (k === 'multipv') info.multipv = +t[++i];
    else if (k === 'nodes') info.nodes = +t[++i];
    else if (k === 'nps') info.nps = +t[++i];
    else if (k === 'time') info.time = +t[++i];
    else if (k === 'hashfull') info.hashfull = +t[++i];
    else if (k === 'score') {
      const kind = t[++i], v = +t[++i];
      const raw = kind === 'mate' && v === 0 ? -1 : v;
      const s = whiteToMove ? raw : -raw;
      if (kind === 'cp') info.cp = s; else info.mate = s;
      if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') { info.bound = true; i++; }
    } else if (k === 'pv') { info.pv = t.slice(i + 1); break; }
  }
  return info;
}

let memoryNoted = false;

export class Engine {
  constructor(name = 'engine', profile = DEFAULT_PROFILE, { strict = false, priority = 2 } = {}) {
    this.name = name;
    this.profile = profile;
    this.strict = strict;
    this.priority = priority;
    this.build = null;
    this.uciOptions = {};
    this.worker = null;
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.busy = false;
    this.pending = 0;
    this.booting = false;
    this.cost = 0;
    this.lastUsed = 0;
    this.heard = 0;
    this.ready = null;
    this.options = {};
    this.seq = 0;
    this.stopBefore = 0;
    this.epoch = 0;
    this.stopped = false;
    this.gen = 0;
    this.crashes = 0;
    this.crashedGen = -1;
    this.lastCrash = null;
  }

  want() { return { ...DEFAULT_PROFILE, ...(typeof this.profile === 'function' ? this.profile() : this.profile) }; }

  idle() { return !this.strict && !this.busy && !this.pending && !this.booting; }

  start() {
    if (this.ready) return this.ready;
    const gen = this.gen;
    this.booting = true;
    let abort;
    const aborted = new Promise((_, reject) => { abort = reject; });
    aborted.catch(() => {});
    this.failStart = (err) => abort(err);
    const p = Promise.race([this.boot(gen), aborted]).finally(() => {
      if (gen === this.gen) { this.booting = false; this.failStart = null; }
    });
    this.ready = p;
    p.catch(() => { if (this.ready === p) { this.ready = null; this.dropWorker(); } });
    return p;
  }

  async boot(gen) {
    const make = await engineWorkerFactory();
    const want = this.want();
    const build = await resolveBuild(want, this, gen);
    if (gen !== this.gen) throw new Error('cancelled');
    if (build.why === 'memory' && !memoryNoted) { memoryNoted = true; emitDownload({ net: 'full', memory: true }); }
    if (build.net === 'full' && !customFactory) {
      try { build.wasm = await fullNet(build.file); } catch (err) {
        if (gen !== this.gen) throw new Error('cancelled');
        return this.fallBack(gen, want, err?.message || 'the download failed');
      }
      if (gen !== this.gen) throw new Error('cancelled');
    }
    try {
      await this.launch(gen, make, build, want);
    } catch (err) {
      if (gen !== this.gen || err?.message === 'cancelled') throw err;
      if (build.net === 'full') return this.fallBack(gen, want, err?.message || 'Stockfish didn\'t start');
      throw err;
    }
  }

  async fallBack(gen, want, reason) {
    const fresh = noteTrouble(reason);
    this.dropWorker();
    if (this.strict) throw new NetError(reason);
    if (fresh) emitDownload({ net: 'full', failed: reason });
    const build = await resolveBuild({ ...want, net: 'lite' }, this, gen);
    if (gen !== this.gen) throw new Error('cancelled');
    build.fellBack = true;
    build.why = reason;
    await this.launch(gen, await engineWorkerFactory(), build, want);
  }

  launch(gen, make, build, want) {
    return new Promise((resolve, reject) => {
      let up = false, boots = 0, cancel = null;
      const max = build.net === 'full' ? 2 : 3;
      const fail = (msg) => {
        if (up) { if (gen === this.gen) this.crash(msg); return; }
        cancel?.();
        cancel = null;
        reject(new Error(gen === this.gen ? msg : 'cancelled'));
      };
      const boot = () => {
        boots++;
        this.dropWorker();
        this.build = build;
        const worker = make(build);
        this.worker = worker;
        this.cost = build.cost || 0;
        live.add(this);
        this.lastUsed = performance.now();
        this.heard = activeNow();
        this.listeners.clear();
        this.uciOptions = {};
        this.options = {};
        worker.onmessage = (e) => {
          if (this.worker !== worker) return;
          this.heard = activeNow();
          const line = typeof e.data === 'string' ? e.data : String(e.data ?? '');
          for (const fn of [...this.listeners]) fn(line);
        };
        worker.onerror = (e) => { if (this.worker === worker) fail(e.message || 'Stockfish failed to load'); };
        this.listeners.add((line) => { if (line.startsWith('retrograde-error ')) fail(line.slice(17)); });
        cancel?.();
        cancel = activeTimeout(() => {
          if (up || gen !== this.gen || this.worker !== worker) return;
          if (boots < max) boot(); else fail('Stockfish didn\'t start');
        }, (build.net === 'full' ? 60000 : 20000) * 1.5 ** (boots - 1));
        this.waitFor((l) => l === 'uciok', () => this.send('uci'), (l) => {
          const m = /^option name (.+?) type (\w+)(?: default (\S*))?(?: min (-?\d+))?(?: max (-?\d+))?/.exec(l);
          if (m) this.uciOptions[m[1]] = { type: m[2], def: m[3], min: m[4] != null ? +m[4] : null, max: m[5] != null ? +m[5] : null };
        })
          .then(() => {
            const clamp = (name, v) => {
              const o = this.uciOptions[name];
              return Math.max(o?.min ?? 1, Math.min(o?.max ?? v, v));
            };
            const hash = clamp('Hash', want.hash || 32);
            this.send(`setoption name Hash value ${hash}`);
            this.options.Hash = hash;
            if (build.multi) {
              const threads = clamp('Threads', build.threads);
              this.send(`setoption name Threads value ${threads}`);
              this.options.Threads = threads;
              build.threads = threads;
            }
            return this.isReady();
          })
          .then(() => {
            if (this.worker !== worker) return;
            cancel?.();
            cancel = null;
            if (gen === this.gen) { up = true; resolve(); } else reject(new Error('cancelled'));
          });
      };
      boot();
    });
  }

  dropWorker() {
    if (this.worker) { this.worker.terminate(); this.worker = null; }
    live.delete(this);
    this.cost = 0;
  }

  send(cmd) { this.worker?.postMessage(cmd); }

  waitFor(pred, kick, onLine) {
    return new Promise((resolve) => {
      if (!this.worker) { resolve(''); return; }
      const fn = (line) => {
        onLine?.(line);
        if (pred(line)) { this.listeners.delete(fn); resolve(line); }
      };
      this.listeners.add(fn);
      kick?.();
    });
  }

  isReady() { return this.waitFor((l) => l === 'readyok', () => this.send('isready')); }

  async setOptions(opts) {
    for (const [k, v] of Object.entries(opts)) {
      if (this.options[k] === v) continue;
      this.options[k] = v;
      this.send(`setoption name ${k} value ${v}`);
    }
    await this.isReady();
  }

  stop() { this.halt(this.seq); }

  halt(upTo) {
    this.stopBefore = Math.max(this.stopBefore, upTo);
    if (!this.busy) return;
    if (!this.stopped) this.stopAt = activeNow();
    this.stopped = true;
    this.send('stop');
  }

  crash(msg) {
    this.crashes++;
    this.lastCrash = msg;
    this.crashedGen = this.gen;
    this.kill();
  }

  go(fen, limits = {}, onInfo) {
    const my = ++this.seq;
    const epoch = this.epoch;
    if (!limits.keep) this.halt(my - 1);
    this.pending++;
    this.lastUsed = performance.now();
    const gone = { best: null, lines: [], stopped: true };
    const budget = limits.infinite ? 0 : limits.nodes ? 30000 + limits.nodes / 5 : limits.movetime ? 30000 + limits.movetime * 3 : 0;
    const quiet = limits.infinite || limits.depth ? 120000 : limits.movetime ? limits.movetime + 20000 : 15000 + (limits.nodes || 0) / 100;
    let dog = null;
    const attempt = async () => {
      for (let tries = 0; ; tries++) {
        if (epoch !== this.epoch) return gone;
        const gen = this.gen;
        let r;
        try { r = await run(gen); } finally { dog?.(); dog = null; }
        if (r !== gone || this.crashedGen !== gen || tries >= 2 || !(limits.keep || my === this.seq)) return r;
      }
    };
    const run = async (gen) => {
      await this.start();
      if (gen !== this.gen) return gone;
      const armed = activeNow();
      const iv = setInterval(() => {
        if (gen !== this.gen) { clearInterval(iv); return; }
        const now = activeNow();
        const late = budget && now - armed > budget;
        const silent = now - Math.max(this.heard, armed) > quiet;
        const deaf = this.busy && this.stopped && now - Math.max(this.stopAt || 0, armed) > 8000;
        if (late || silent || deaf) {
          clearInterval(iv);
          this.crash('Stockfish stopped answering');
        }
      }, 2000);
      dog = () => clearInterval(iv);
      if (my !== this.seq && !limits.keep) return { best: null, lines: [], skipped: true };
      if (limits.options) await this.setOptions(limits.options);
      if (gen !== this.gen) return gone;
      await this.setOptions({ MultiPV: limits.multipv || 1 });
      if (gen !== this.gen) return gone;
      if (my !== this.seq && !limits.keep) return { best: null, lines: [], skipped: true };
      if (!limits.keep && my <= this.stopBefore) return { best: null, lines: [], stopped: true };
      const whiteToMove = limits.relative ? true : (fen.split(' ')[1] || 'w') === 'w';
      const lines = [], exact = new Map();
      this.busy = true;
      this.stopped = false;
      this.send(`position fen ${fen}`);
      let cmd = 'go';
      if (limits.infinite) cmd += ' infinite';
      else {
        if (limits.depth) cmd += ` depth ${limits.depth}`;
        if (limits.movetime) cmd += ` movetime ${limits.movetime}`;
        if (limits.nodes) cmd += ` nodes ${limits.nodes}`;
      }
      if (limits.searchmoves?.length) cmd += ` searchmoves ${limits.searchmoves.join(' ')}`;
      const done = await this.waitFor((l) => l.startsWith('bestmove'), () => this.send(cmd), (l) => {
        if (!l.startsWith('info') || !l.includes(' score ') || !(l.includes(' pv ') || l.includes(' depth 0 '))) return;
        const info = parseInfo(l, whiteToMove);
        const at = (info.multipv || 1) - 1, mv = info.pv?.[0];
        if (info.bound) {
          const known = mv && exact.get(mv);
          if (known) lines[at] = { ...known, multipv: info.multipv || 1 };
          else if (lines[at]?.pv?.[0] !== mv) lines[at] = info;
          return;
        }
        if (mv) exact.set(mv, info);
        lines[at] = info;
        onInfo?.(info, lines);
      });
      this.busy = false;
      this.lastUsed = performance.now();
      if (gen !== this.gen) return gone;
      const best = done.split(' ')[1];
      const seen = new Set();
      const out = lines.filter((x) => {
        if (!x) return false;
        const mv = x.pv?.[0];
        if (mv && seen.has(mv)) return false;
        if (mv) seen.add(mv);
        return true;
      });
      return { best: best && best !== '(none)' ? best : null, lines: out, stopped: this.stopped };
    };
    const p = this.queue.then(attempt, attempt).finally(() => { this.pending--; this.lastUsed = performance.now(); });
    this.queue = p.catch(() => {});
    return p;
  }

  async evaluateRelative(fen, nodes = 40000) {
    const stm = (fen.split(' ')[1] || 'w') === 'w' ? 'w' : 'b';
    const r = await this.go(fen, { nodes, keep: true, relative: true });
    if (r.stopped) throw new Error('cancelled');
    const l = r.lines[0] || {};
    return { stm, cp: l.cp ?? null, mate: l.mate ?? null, best: r.best };
  }

  kill() {
    this.gen++;
    this.dropWorker();
    this.ready = null;
    this.booting = false;
    this.failStart?.(new Error('cancelled'));
    this.failStart = null;
    for (const fn of [...this.listeners]) { fn('readyok'); fn('bestmove (none)'); }
    this.listeners.clear();
    this.options = {};
    this.busy = false;
  }

  terminate() {
    this.epoch++;
    this.kill();
    this.queue = Promise.resolve();
  }
}

export function winPct(ev) {
  if (ev.mate !== undefined && ev.mate !== null) return ev.mate > 0 ? 100 : 0;
  const cp = Math.max(-1500, Math.min(1500, ev.cp ?? 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function moveAccuracy(before, after) {
  const drop = Math.max(0, before - after);
  const a = 103.1668 * Math.exp(-0.04354 * drop) - 3.1669 + 1;
  return Math.max(0, Math.min(100, a));
}

export function formatEval(ev) {
  if (!ev) return '';
  if (ev.mate !== undefined && ev.mate !== null) return (ev.mate > 0 ? '#' : '#-') + Math.abs(ev.mate);
  const v = (ev.cp ?? 0) / 100;
  return (v > 0 ? '+' : '') + v.toFixed(1);
}

const elo = (e) => ({ label: String(e), elo: e, opts: { 'Skill Level': 20, 'UCI_LimitStrength': 'true', 'UCI_Elo': e }, limits: { movetime: 1000 } });
export const LEVELS = [
  { label: '≈800', opts: { 'UCI_LimitStrength': 'false', 'Skill Level': 0 }, limits: { depth: 1 }, fixed: true },
  { label: '≈1000', opts: { 'UCI_LimitStrength': 'false', 'Skill Level': 2 }, limits: { depth: 3 }, fixed: true },
  { label: '≈1200', opts: { 'UCI_LimitStrength': 'false', 'Skill Level': 5 }, limits: { depth: 5, movetime: 300 }, fixed: true },
  ...[1400, 1600, 1800, 2000, 2200, 2400, 2600, 2800, 3000].map(elo),
  { label: 'Full strength', opts: { 'Skill Level': 20, 'UCI_LimitStrength': 'false' }, limits: { movetime: 1500 }, full: true },
];

export const THINK_TIMES = [0, 300, 1000, 3000, 10000, 30000, 60000];

export function levelLimits(level, ms) {
  const lv = LEVELS[level] || LEVELS[3];
  if (!ms || lv.fixed) return { ...lv.limits };
  return { movetime: ms };
}
