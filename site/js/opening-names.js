import { fnv } from './book.js';

let loading = null;
export function loadOpeningNames(url = new URL('../book/openings.json', import.meta.url)) {
  if (!loading) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    const p = fetch(url, { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (j?.positions ? new Map(Object.entries(j.positions)) : null))
      .catch(() => null)
      .then((m) => { clearTimeout(timer); if (!m && loading === p) setTimeout(() => { if (loading === p) loading = null; }, 30000); return m; });
    loading = p;
  }
  return loading;
}

export function openingAt(names, fen) {
  const v = names?.get(fnv(fen.split(' ').slice(0, 4).join(' ')).toString(36));
  if (!v) return null;
  const i = v.indexOf('|');
  return { eco: v.slice(0, i), name: v.slice(i + 1) };
}

export function openingTrail(names, fens) {
  const out = [];
  let cur = null;
  fens.forEach((fen, i) => {
    const o = openingAt(names, fen);
    if (o) cur = { ...o, at: i };
    out.push(cur ? { ...cur, exact: !!o } : null);
  });
  return out;
}

export function openingText(o) {
  return o ? `${o.eco} · ${o.name}` : '';
}
