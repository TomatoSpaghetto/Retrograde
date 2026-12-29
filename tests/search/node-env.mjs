import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE = path.resolve(HERE, '../../site');
const STOCKFISH = path.join(SITE, 'vendor/stockfish/stockfish-19-lite-single.js');

globalThis.location ??= new URL('http://localhost/');

class StockfishProcess {
  constructor() {
    if (!fs.existsSync(STOCKFISH)) throw new Error('Run fetch-stockfish.sh first: ' + STOCKFISH + ' is missing');
    this.proc = spawn(process.execPath, [STOCKFISH], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.onmessage = null;
    this.onerror = null;
    let buf = '';
    this.proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        this.onmessage?.({ data: line });
      }
    });
    this.proc.on('error', (e) => this.onerror?.(e));
  }
  postMessage(cmd) { if (this.proc.exitCode === null) this.proc.stdin.write(cmd + '\n'); }
  terminate() { try { this.proc.kill(); } catch {} }
}

let W = null;
export async function wasm() {
  if (!W) {
    W = await import(path.join(SITE, 'pkg/web.js'));
    await W.default({ module_or_path: fs.readFileSync(path.join(SITE, 'pkg/web_bg.wasm')) });
  }
  return W;
}

export class NodeOracle {
  constructor(w) { this.W = w; }
  async children(fen, target, opts) { return JSON.parse(this.W.retro_children(fen, target, JSON.stringify(opts || {}))); }
  async bounds(fen, target, opts) { return JSON.parse(this.W.retro_bounds(fen, target, JSON.stringify(opts || {}))); }
  async complete(fen, target, maxPlies, opts, width, maxWidth, ms) {
    return JSON.parse(this.W.retro_complete(fen, target, maxPlies, JSON.stringify(opts || {}), width, maxWidth, ms));
  }
  async unmoves(fen) { return JSON.parse(this.W.retro_unmoves(fen)); }
  async check(start, target, opts) { return JSON.parse(this.W.retro_check(start || '', target, JSON.stringify(opts || {}))); }
  async graph(fen, target, minPlies, maxPlies, opts, maxPositions, nodeLimit, ms) {
    return JSON.parse(this.W.retro_graph(fen, target, minPlies, maxPlies, JSON.stringify(opts || {}), maxPositions, nodeLimit, ms));
  }
  async feasible(fen, target, maxPlies, opts, nodeLimit) { return JSON.parse(this.W.retro_feasible(fen, target, maxPlies, JSON.stringify(opts || {}), nodeLimit)); }
  terminate() {}
}

export async function book() {
  const { bookFromJson } = await import(path.join(SITE, 'js/book.js'));
  return bookFromJson(JSON.parse(fs.readFileSync(path.join(SITE, 'book/masters.json'), 'utf8')));
}

export async function setup() {
  const w = await wasm();
  const engine = await import(path.join(SITE, 'js/engine.js'));
  engine.setEngineWorkerFactory(() => new StockfishProcess());
  return { W: w, engine };
}
