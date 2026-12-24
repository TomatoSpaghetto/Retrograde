// Runs the Rust solver off the main thread. To cancel, the page terminates this worker.
import init, * as wasm from '../pkg/web.js';

const ready = init();

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    await ready;
    if (type === 'check') {
      const { start, target, opts } = e.data;
      self.postMessage({ id, type: 'done', result: JSON.parse(wasm.retro_check(start || '', target, JSON.stringify(opts || {}))) });
    } else if (type === 'children') {
      const { fen, target, opts } = e.data;
      self.postMessage({ id, type: 'done', result: JSON.parse(wasm.retro_children(fen, target, JSON.stringify(opts || {}))) });
    } else if (type === 'feasible') {
      const { fen, target, maxPlies, opts, nodeLimit } = e.data;
      self.postMessage({ id, type: 'done', result: JSON.parse(wasm.retro_feasible(fen, target, maxPlies, JSON.stringify(opts || {}), nodeLimit)) });
    } else if (type === 'solve') {
      let last = 0;
      const res = wasm.retro_solve(JSON.stringify(e.data.req), (p) => {
        const now = Date.now();
        if (now - last > 120) { last = now; self.postMessage({ id, type: 'progress', progress: JSON.parse(p) }); }
        return true;
      });
      self.postMessage({ id, type: 'done', result: JSON.parse(res) });
    }
  } catch (err) {
    self.postMessage({ id, type: 'done', result: { ok: false, error: String(err?.message || err) } });
  }
};
