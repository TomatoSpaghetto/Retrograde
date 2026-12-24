// Stockfish (WebAssembly, single-threaded "lite" build) running in a Web Worker, spoken to over UCI.
import { LOCAL_STOCKFISH } from './config.js';
//
// Two ways to load it:
//  * Local copy: site/vendor/stockfish/ holds the official npm files (fetch-stockfish.sh puts them
//    there and sets LOCAL_STOCKFISH in config.js).
//  * Hosted page that may only load scripts from a CDN (no .wasm fetches): a small worker loads the
//    official stockfish@19.0.1 lite WebAssembly as base64 from the npm package stockfish-19-lite-wasm,
//    checks its SHA-256 against the official build, and hands those bytes to the official engine script.
const LOCAL_JS = new URL('../vendor/stockfish/stockfish-19-lite-single.js', import.meta.url).href;
const params = new URLSearchParams(location.search);
const LOCAL_CDN = params.get('cdn') === 'local' ? location.origin + '/_cdn/' : null;
const CDN = LOCAL_CDN || 'https://cdn.jsdelivr.net/npm/';
// jsDelivr won't serve files from the (very large) stockfish package, so its engine script comes from unpkg.
const ENGINE_URLS = LOCAL_CDN ? [LOCAL_CDN + 'stockfish@19.0.1/bin/stockfish-19-lite-single.js']
  : ['https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single.js', 'https://cdn.jsdelivr.net/npm/stockfish@19.0.1/bin/stockfish-19-lite-single.js'];
// SHA-256 of bin/stockfish-19-lite-single.wasm in the official npm package stockfish@19.0.1.
const WASM_SHA256 = 'ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de';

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
// The engine script fetches its .wasm; answer that one request from the checked bytes.
self.fetch = async () => {
  if (!(await ok)) {
    postMessage('retrograde-error Stockfish download failed its integrity check, so it was not run.');
    throw new Error('integrity');
  }
  return new Response(bin, { headers: { 'Content-Type': 'application/wasm' } });
};
let loaded = false;
for (const u of engineUrls) {
  try { importScripts(u); loaded = true; break; } catch (e) { /* try the next copy */ }
}
if (!loaded) postMessage('retrograde-error Stockfish could not be downloaded from the CDN.');
`;

let workerFactory = null;
function engineWorkerFactory() {
  if (!workerFactory) {
    workerFactory = (async () => {
      if (LOCAL_STOCKFISH && !LOCAL_CDN) return () => new Worker(LOCAL_JS);
      const url = URL.createObjectURL(new Blob([CDN_WORKER], { type: 'text/javascript' }));
      return () => new Worker(url);
    })();
  }
  return workerFactory;
}

/** Parses a UCI "info" line. Scores are converted to White's point of view. */
function parseInfo(line, whiteToMove) {
  const t = line.split(' ');
  const info = {};
  for (let i = 1; i < t.length; i++) {
    const k = t[i];
    if (k === 'depth') info.depth = +t[++i];
    else if (k === 'multipv') info.multipv = +t[++i];
    else if (k === 'nodes') info.nodes = +t[++i];
    else if (k === 'nps') info.nps = +t[++i];
    else if (k === 'score') {
      const kind = t[++i], v = +t[++i];
      // "mate 0" means the side to move is already checkmated.
      const raw = kind === 'mate' && v === 0 ? -1 : v;
      const s = whiteToMove ? raw : -raw;
      if (kind === 'cp') info.cp = s; else info.mate = s;
      if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') { info.bound = true; i++; }
    } else if (k === 'pv') { info.pv = t.slice(i + 1); break; }
  }
  return info;
}

export class Engine {
  constructor(name = 'engine') {
    this.name = name;
    this.worker = null;
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.busy = false;
    this.ready = null;
    this.options = {};
    this.seq = 0;
  }

  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise(async (resolve, reject) => {
      try {
        this.worker = (await engineWorkerFactory())();
      } catch (err) { reject(err); return; }
      this.worker.onmessage = (e) => {
        const line = typeof e.data === 'string' ? e.data : String(e.data ?? '');
        for (const fn of [...this.listeners]) fn(line);
      };
      this.worker.onerror = (e) => reject(new Error(e.message || 'Stockfish failed to load'));
      this.listeners.add((line) => { if (line.startsWith('retrograde-error ')) reject(new Error(line.slice(17))); });
      this.waitFor((l) => l === 'uciok', () => this.send('uci'))
        .then(() => { this.send('setoption name Hash value 32'); return this.isReady(); })
        .then(resolve, reject);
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

  /** Sets UCI options, only sending ones that changed. Must run while idle (queued). */
  async setOptions(opts) {
    for (const [k, v] of Object.entries(opts)) {
      if (this.options[k] === v) continue;
      this.options[k] = v;
      this.send(`setoption name ${k} value ${v}`);
    }
    await this.isReady();
  }

  /** Stops whatever search is running. */
  stop() { if (this.busy) this.send('stop'); }

  /**
   * Searches a position. Any running search is stopped first.
   * limits: {depth, movetime, nodes, infinite, multipv, options}
   * onInfo(info) streams parsed info lines (White's point of view).
   * Resolves {best, lines: [{multipv, cp|mate, depth, pv}]}.
   */
  go(fen, limits = {}, onInfo) {
    const my = ++this.seq;
    this.stop();
    const run = async () => {
      await this.start();
      // A newer request arrived while this one waited its turn: skip it (unless asked to keep it).
      if (my !== this.seq && !limits.keep) return { best: null, lines: [], skipped: true };
      if (limits.options) await this.setOptions(limits.options);
      await this.setOptions({ MultiPV: limits.multipv || 1 });
      if (my !== this.seq && !limits.keep) return { best: null, lines: [], skipped: true };
      const whiteToMove = (fen.split(' ')[1] || 'w') === 'w';
      const lines = [];
      this.busy = true;
      this.send(`position fen ${fen}`);
      let cmd = 'go';
      if (limits.infinite) cmd += ' infinite';
      else {
        if (limits.depth) cmd += ` depth ${limits.depth}`;
        if (limits.movetime) cmd += ` movetime ${limits.movetime}`;
        if (limits.nodes) cmd += ` nodes ${limits.nodes}`;
      }
      // searchmoves must come last: it takes every remaining token.
      if (limits.searchmoves?.length) cmd += ` searchmoves ${limits.searchmoves.join(' ')}`;
      const done = await this.waitFor((l) => l.startsWith('bestmove'), () => this.send(cmd), (l) => {
        if (!l.startsWith('info') || !l.includes(' pv ') || !l.includes(' score ')) return;
        const info = parseInfo(l, whiteToMove);
        if (info.bound) return;
        lines[(info.multipv || 1) - 1] = info;
        onInfo?.(info, lines);
      });
      this.busy = false;
      const best = done.split(' ')[1];
      return { best: best && best !== '(none)' ? best : null, lines: lines.filter(Boolean) };
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Quick evaluation of one position, White's point of view: {cp} or {mate}. */
  async evaluate(fen, nodes = 60000) {
    const r = await this.go(fen, { nodes, keep: true });
    const l = r.lines[0] || {};
    return { cp: l.cp, mate: l.mate, best: r.best, pv: l.pv || [] };
  }

  terminate() {
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.listeners.clear();
    this.options = {};
    this.busy = false;
    this.queue = Promise.resolve();
  }
}

/** Win probability (0..100) for White from an eval, using lichess's model. */
export function winPct(ev) {
  if (ev.mate !== undefined && ev.mate !== null) return ev.mate > 0 ? 100 : 0;
  const cp = Math.max(-1500, Math.min(1500, ev.cp ?? 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/** Move accuracy (0..100) from the mover's win% before and after the move (lichess formula). */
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

/** Strength levels for the bot. */
export const LEVELS = [
  { label: '≈800', opts: { 'UCI_LimitStrength': 'false', 'Skill Level': 0 }, limits: { depth: 1 } },
  { label: '≈1000', opts: { 'UCI_LimitStrength': 'false', 'Skill Level': 2 }, limits: { depth: 3 } },
  { label: '≈1200', opts: { 'UCI_LimitStrength': 'false', 'Skill Level': 5 }, limits: { depth: 5, movetime: 300 } },
  { label: '1400', opts: { 'Skill Level': 20, 'UCI_LimitStrength': 'true', 'UCI_Elo': 1400 }, limits: { movetime: 500 } },
  { label: '1700', opts: { 'Skill Level': 20, 'UCI_LimitStrength': 'true', 'UCI_Elo': 1700 }, limits: { movetime: 600 } },
  { label: '2000', opts: { 'Skill Level': 20, 'UCI_LimitStrength': 'true', 'UCI_Elo': 2000 }, limits: { movetime: 800 } },
  { label: '2400', opts: { 'Skill Level': 20, 'UCI_LimitStrength': 'true', 'UCI_Elo': 2400 }, limits: { movetime: 1000 } },
  { label: 'Max', opts: { 'Skill Level': 20, 'UCI_LimitStrength': 'false' }, limits: { movetime: 1500 } },
];
