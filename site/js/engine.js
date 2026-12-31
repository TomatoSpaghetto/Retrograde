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
    present.set(name, fetch(VENDOR + name, { method: 'HEAD', cache: 'no-store' }).then((r) => r.ok, () => false));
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
      return { local: true, full: fullJs && fullWasm, multi: { lite: isolated && liteMt, full: isolated && fullMt && fullMtWasm && fullJs && fullWasm }, isolated, cores };
    })();
  }
  return availability;
}

async function resolveBuild(profile) {
  const want = { ...DEFAULT_PROFILE, ...profile };
  if (customFactory) return { net: 'lite', multi: false, file: BUILDS.lite.single, threads: 1, fellBack: false };
  const a = await engineAvailability();
  const net = want.net === 'full' && a.full ? 'full' : 'lite';
  const multi = a.multi[net] && (want.threads > 1 || net === 'full');
  return { net, multi, file: BUILDS[net][multi ? 'multi' : 'single'], threads: multi ? Math.max(1, want.threads) : 1, fellBack: net !== want.net };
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

async function downloadNet(wasm) {
  const url = VENDOR + wasm;
  const expected = expectedBytes(wasm);
  let cache = null;
  try { cache = await caches.open(NET_CACHE); } catch {}
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const blob = await hit.blob();
        if (blob.size && blob.size === +hit.headers.get('x-net-size') && (!expected || blob.size === expected)) {
          return URL.createObjectURL(blob.type === 'application/wasm' ? blob : new Blob([blob], { type: 'application/wasm' }));
        }
        await cache.delete(url);
      }
    } catch {}
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`the download failed (${res.status})`);
  const plain = !res.headers.get('content-encoding');
  const length = plain ? +res.headers.get('content-length') || 0 : 0;
  const total = expected || length;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0, shown = 0;
  emitDownload({ net: 'full', loaded, total, percent: 0, done: false });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    if (performance.now() - shown > 250) {
      shown = performance.now();
      emitDownload({ net: 'full', loaded, total, percent: total ? Math.min(1, loaded / total) : 0, done: false });
    }
  }
  if (length && loaded !== length) throw new Error('the download was cut short');
  const blob = new Blob(chunks, { type: 'application/wasm' });
  chunks.length = 0;
  emitDownload({ net: 'full', loaded, total: loaded, percent: 1, done: true });
  cache?.put(url, new Response(blob, { headers: { 'Content-Type': 'application/wasm', 'x-net-size': String(blob.size) } })).catch(() => {});
  return URL.createObjectURL(blob);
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

export class Engine {
  constructor(name = 'engine', profile = DEFAULT_PROFILE) {
    this.name = name;
    this.profile = profile;
    this.build = null;
    this.uciOptions = {};
    this.worker = null;
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.busy = false;
    this.ready = null;
    this.options = {};
    this.seq = 0;
    this.stopped = false;
    this.gen = 0;
    this.crashes = 0;
    this.crashedGen = -1;
    this.lastCrash = null;
  }

  start() {
    if (this.ready) return this.ready;
    const gen = this.gen;
    this.ready = new Promise(async (resolve, reject) => {
      this.failStart = reject;
      let make, build;
      try {
        make = await engineWorkerFactory();
        build = await resolveBuild(typeof this.profile === 'function' ? this.profile() : this.profile);
      } catch (err) { reject(err); return; }
      if (gen !== this.gen) { reject(new Error('cancelled')); return; }
      const want = { ...DEFAULT_PROFILE, ...(typeof this.profile === 'function' ? this.profile() : this.profile) };
      let fell = false, up = false, slow = null;
      const failed = (msg) => {
        if (up) { if (gen === this.gen) this.crash(msg); return; }
        if (fell) return;
        clearTimeout(slow);
        if (build.net === 'full' && gen === this.gen) {
          fell = true;
          this.worker?.terminate();
          this.ready = null;
          const was = this.profile;
          this.profile = { ...want, net: 'lite' };
          this.start().then(() => { this.profile = was; this.build.fellBack = true; resolve(); }, reject);
          emitDownload({ net: 'full', failed: msg });
          return;
        }
        reject(new Error(msg));
      };
      if (build.net === 'full' && !customFactory) {
        try { build.wasm = await fullNet(build.file); } catch (err) {
          if (gen === this.gen) failed(err?.message || 'the download failed');
          else reject(new Error('cancelled'));
          return;
        }
        if (gen !== this.gen) { reject(new Error('cancelled')); return; }
      }
      let boots = 0;
      const boot = () => {
        boots++;
        this.worker?.terminate();
        this.build = build;
        const worker = make(build);
        this.worker = worker;
        this.listeners.clear();
        this.uciOptions = {};
        this.options = {};
        worker.onmessage = (e) => {
          if (this.worker !== worker) return;
          const line = typeof e.data === 'string' ? e.data : String(e.data ?? '');
          for (const fn of [...this.listeners]) fn(line);
        };
        worker.onerror = (e) => { if (this.worker === worker) failed(e.message || 'Stockfish failed to load'); };
        this.listeners.add((line) => { if (line.startsWith('retrograde-error ')) failed(line.slice(17)); });
        clearTimeout(slow);
        slow = setTimeout(() => {
          if (up || gen !== this.gen || this.worker !== worker) return;
          if (boots < 3) boot(); else failed('Stockfish didn\'t start');
        }, (build.net === 'full' ? 120000 : 20000) * 2 ** (boots - 1));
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
            clearTimeout(slow);
            if (gen === this.gen) { up = true; resolve(); } else reject(new Error('cancelled'));
          }, (err) => { clearTimeout(slow); reject(err); });
      };
      boot();
    });
    return this.ready;
  }

  send(cmd) { this.worker?.postMessage(cmd); }

  waitFor(pred, kick, onLine) {
    return new Promise((resolve) => {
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

  stop() {
    if (!this.busy) return;
    this.stopped = true;
    this.send('stop');
  }

  crash(msg) {
    this.crashes++;
    this.lastCrash = msg;
    this.crashedGen = this.gen;
    const queue = this.queue;
    this.terminate();
    this.queue = queue;
  }

  go(fen, limits = {}, onInfo) {
    const my = ++this.seq;
    if (!limits.keep) this.stop();
    const gone = { best: null, lines: [], stopped: true };
    const budget = limits.infinite ? 0 : limits.nodes ? 30000 + limits.nodes / 5 : limits.movetime ? 30000 + limits.movetime * 3 : 0;
    let dog = null;
    const attempt = async () => {
      for (let tries = 0; ; tries++) {
        const gen = this.gen;
        let r;
        try { r = await run(gen); } finally { clearTimeout(dog); dog = null; }
        if (r !== gone || this.crashedGen !== gen || tries >= 2 || !(limits.keep || my === this.seq)) return r;
      }
    };
    const run = async (gen) => {
      await this.start();
      if (gen !== this.gen) return gone;
      if (budget) dog = setTimeout(() => { if (gen === this.gen) this.crash('Stockfish stopped answering'); }, budget);
      if (my !== this.seq && !limits.keep) return { best: null, lines: [], skipped: true };
      if (limits.options) await this.setOptions(limits.options);
      await this.setOptions({ MultiPV: limits.multipv || 1 });
      if (gen !== this.gen) return gone;
      if (my !== this.seq && !limits.keep) return { best: null, lines: [], skipped: true };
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
    const p = this.queue.then(attempt, attempt);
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

  terminate() {
    this.gen++;
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.failStart?.(new Error('cancelled'));
    this.failStart = null;
    for (const fn of [...this.listeners]) { fn('readyok'); fn('bestmove (none)'); }
    this.listeners.clear();
    this.options = {};
    this.busy = false;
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
