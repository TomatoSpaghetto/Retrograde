const KEY = 'retrograde.days.v1';
const GOAL = 10;

export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); return s && typeof s === 'object' ? s : {}; } catch { return {}; }
}
let days = load();
const subs = new Set();
function save() {
  const keys = Object.keys(days).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete days[k];
  try { localStorage.setItem(KEY, JSON.stringify(days)); } catch {}
  for (const fn of subs) fn();
}

if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === KEY) { days = load(); for (const fn of subs) fn(); } });

export function logActivity(kind, n = 1) {
  days = load();
  const d = today();
  days[d] = days[d] || {};
  days[d][kind] = (days[d][kind] || 0) + n;
  save();
}

export function onActivity(fn) { subs.add(fn); return () => subs.delete(fn); }
export const dayCounts = (d = today()) => days[d] || {};
const total = (c) => Object.values(c || {}).reduce((a, b) => a + b, 0);

export function streak() {
  let n = 0;
  const d = new Date();
  if (total(days[today(d)]) < GOAL) d.setDate(d.getDate() - 1);
  while (total(days[today(d)]) >= GOAL) { n++; d.setDate(d.getDate() - 1); }
  return { days: n, todayDone: total(days[today()]) >= GOAL, todayCount: total(days[today()]), goal: GOAL };
}

export function recentDays(n = 14) {
  const out = [];
  const d = new Date();
  d.setDate(d.getDate() - (n - 1));
  for (let i = 0; i < n; i++) { out.push({ day: today(d), count: total(days[today(d)]) }); d.setDate(d.getDate() + 1); }
  return out;
}
