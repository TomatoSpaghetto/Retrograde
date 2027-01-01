const PROMO = ['', 'n', 'b', 'r', 'q'];
const name = (s) => String.fromCharCode(97 + (s & 7)) + String.fromCharCode(49 + (s >> 3));

export function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export class Book {
  constructor(buf) {
    const dv = new DataView(buf);
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== 'RBK1') throw new Error('not an opening book');
    this.dv = dv;
    this.n = dv.getUint32(4, true);
    this.games = dv.getUint32(8, true);
    this.plies = dv.getUint16(12, true);
  }

  hashAt(i) { return this.dv.getUint32(16 + i * 8, true); }

  moves(fen) {
    const h = fnv(fen.split(' ').slice(0, 4).join(' '));
    let lo = 0, hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.hashAt(mid) < h) lo = mid + 1; else hi = mid;
    }
    const out = [];
    for (let i = lo; i < this.n && this.hashAt(i) === h; i++) {
      const m = this.dv.getUint16(20 + i * 8, true);
      out.push({ u: name(m & 63) + name((m >> 6) & 63) + PROMO[m >> 12], n: this.dv.getUint16(22 + i * 8, true) });
    }
    return out;
  }
}

export function bookFromJson(j) {
  if (j?.format !== 'RBK1' || typeof j.base64 !== 'string') throw new Error('not an opening book');
  const raw = atob(j.base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Book(bytes.buffer);
}

let loading = null;
export function loadBook(url = new URL('../book/masters.json', import.meta.url)) {
  if (!loading) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    const p = fetch(url, { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (j ? bookFromJson(j) : null))
      .catch(() => null)
      .then((b) => { clearTimeout(timer); if (!b && loading === p) setTimeout(() => { if (loading === p) loading = null; }, 30000); return b; });
    loading = p;
  }
  return loading;
}
