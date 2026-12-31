const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dos(date) {
  const d = date instanceof Date && !Number.isNaN(+date) && date.getFullYear() >= 1980 ? date : new Date(1980, 0, 1);
  return {
    time: ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff,
    date: (((Math.min(2107, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff,
    unix: Math.max(0, Math.floor(+d / 1000)),
  };
}

let canDeflate = null;
async function deflate(bytes) {
  if (canDeflate === false) return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const out = new Uint8Array(await new Response(stream).arrayBuffer());
    canDeflate = true;
    return out;
  } catch {
    canDeflate = false;
    return null;
  }
}

export const MAX_ENTRIES = 65535;

export async function makeZip(files, { onProgress } = {}) {
  if (files.length > MAX_ENTRIES) throw new Error(`A zip can hold at most ${MAX_ENTRIES.toLocaleString()} files.`);
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0, done = 0;
  const packed = new Array(files.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(12, files.length) }, async () => {
    while (next < files.length) {
      const i = next++;
      const f = files[i];
      const dir = f.name.endsWith('/');
      const data = dir ? new Uint8Array(0) : typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const squeezed = data.length > 64 ? await deflate(data) : null;
      const use = squeezed && squeezed.length < data.length ? squeezed : data;
      packed[i] = { name: enc.encode(f.name), dir, crc: crc32(data), size: data.length, body: use, method: use === data ? 0 : 8, when: dos(f.date) };
      done++;
      if (onProgress && done % 200 === 0) onProgress(done, files.length);
    }
  }));
  for (const p of packed) {
    const extra = new Uint8Array(9);
    const ev = new DataView(extra.buffer);
    ev.setUint16(0, 0x5455, true);
    ev.setUint16(2, 5, true);
    ev.setUint8(4, 1);
    ev.setUint32(5, p.when.unix, true);
    const head = new Uint8Array(30 + p.name.length + extra.length);
    const h = new DataView(head.buffer);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true);
    h.setUint16(8, p.method, true);
    h.setUint16(10, p.when.time, true);
    h.setUint16(12, p.when.date, true);
    h.setUint32(14, p.crc, true);
    h.setUint32(18, p.body.length, true);
    h.setUint32(22, p.size, true);
    h.setUint16(26, p.name.length, true);
    h.setUint16(28, extra.length, true);
    head.set(p.name, 30);
    head.set(extra, 30 + p.name.length);
    const cen = new Uint8Array(46 + p.name.length + extra.length);
    const c = new DataView(cen.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, p.method, true);
    c.setUint16(12, p.when.time, true);
    c.setUint16(14, p.when.date, true);
    c.setUint32(16, p.crc, true);
    c.setUint32(20, p.body.length, true);
    c.setUint32(24, p.size, true);
    c.setUint16(28, p.name.length, true);
    c.setUint16(30, extra.length, true);
    c.setUint32(38, p.dir ? 0x10 : 0, true);
    c.setUint32(42, offset, true);
    cen.set(p.name, 46);
    cen.set(extra, 46 + p.name.length);
    parts.push(head, p.body);
    central.push(cen);
    offset += head.length + p.body.length;
  }
  const size = central.reduce((a, x) => a + x.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, packed.length, true);
  e.setUint16(10, packed.length, true);
  e.setUint32(12, size, true);
  e.setUint32(16, offset, true);
  onProgress?.(files.length, files.length);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

export function isZip(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5) && (bytes[3] === 4 || bytes[3] === 6);
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readZip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('That file isn\'t a zip, or it is damaged.');
  let count = dv.getUint16(end + 10, true), at = dv.getUint32(end + 16, true);
  if ((count === 0xffff || at === 0xffffffff) && end >= 20 && dv.getUint32(end - 20, true) === 0x07064b50) {
    const z = Number(dv.getBigUint64(end - 12, true));
    if (dv.getUint32(z, true) === 0x06064b50) { count = Number(dv.getBigUint64(z + 32, true)); at = Number(dv.getBigUint64(z + 48, true)); }
  }
  const utf8 = new TextDecoder(), latin = new TextDecoder('latin1');
  const out = [];
  for (let n = 0; n < count && at + 46 <= buf.length; n++) {
    if (dv.getUint32(at, true) !== 0x02014b50) break;
    const flags = dv.getUint16(at + 8, true), method = dv.getUint16(at + 10, true);
    let csize = dv.getUint32(at + 20, true), usize = dv.getUint32(at + 24, true), off = dv.getUint32(at + 42, true);
    const nlen = dv.getUint16(at + 28, true), xlen = dv.getUint16(at + 30, true), clen = dv.getUint16(at + 32, true);
    const name = (flags & 0x800 ? utf8 : latin).decode(buf.subarray(at + 46, at + 46 + nlen));
    for (let x = at + 46 + nlen; x + 4 <= at + 46 + nlen + xlen;) {
      const id = dv.getUint16(x, true), size = dv.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (off === 0xffffffff) off = Number(dv.getBigUint64(q, true));
      }
      x += 4 + size;
    }
    at += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    out.push({
      name, size: usize, encrypted: !!(flags & 1), method,
      async bytes() {
        if (flags & 1) throw new Error(`${name} is encrypted.`);
        if (dv.getUint32(off, true) !== 0x04034b50) throw new Error(`${name} is damaged.`);
        const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
        const data = buf.subarray(start, start + csize);
        if (method === 0) return data;
        if (method === 8) return inflate(data);
        throw new Error(`${name} is packed in a way this can't read.`);
      },
      async text() { return utf8.decode(await this.bytes()); },
    });
  }
  return out;
}
