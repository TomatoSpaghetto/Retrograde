// Runs the Rust image reader off the main thread.
import init, * as wasm from '../pkg/web.js';

const ready = init();

self.onmessage = async (e) => {
  const { id, type, width, height } = e.data;
  try {
    await ready;
    const data = new Uint8Array(e.data.buffer);
    let out;
    if (type === 'detect') out = wasm.vision_detect(data, width, height);
    else if (type === 'read') out = wasm.vision_read(data, width, height, JSON.stringify(e.data.opts));
    else if (type === 'learn') {
      const { quad, whiteAtBottom, placement, source, prev } = e.data;
      out = wasm.vision_learn(data, width, height, JSON.stringify(quad), whiteAtBottom, placement, source, prev ? JSON.stringify(prev) : '');
    }
    self.postMessage({ id, result: JSON.parse(out) });
  } catch (err) {
    self.postMessage({ id, result: { ok: false, error: String(err?.message || err) } });
  }
};
