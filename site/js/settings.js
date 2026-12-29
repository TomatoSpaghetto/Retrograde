const KEY = 'retrograde.engine.v1';

export const GRADES = {
  fast: { label: 'Fast', nodes: 10000, note: 'about twice as many positions searched' },
  standard: { label: 'Standard', nodes: 20000, note: 'lichess-like grades, the default' },
  strong: { label: 'Strong', nodes: 60000, note: 'steadier grades, about a third as many positions' },
  deep: { label: 'Deep', nodes: 200000, note: 'most trustworthy grades, for long searches' },
};

export const ENGINE_DEFAULTS = {
  net: 'lite',
  threads: 1,
  hash: 64,
  depth: 24,
  lines: 3,
  grade: 'standard',
  searchNet: 'lite',
  searchEngines: 0,
  cloud: true,
  isolate: false,
};

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    const s = { ...ENGINE_DEFAULTS };
    for (const k of Object.keys(ENGINE_DEFAULTS)) if (typeof raw[k] === typeof ENGINE_DEFAULTS[k]) s[k] = raw[k];
    if (!GRADES[s.grade]) s.grade = ENGINE_DEFAULTS.grade;
    return s;
  } catch {
    return { ...ENGINE_DEFAULTS };
  }
}

let current = load();
const subs = new Set();

export function engineSettings() { return current; }

export function updateEngineSettings(patch) {
  const changed = {};
  for (const [k, v] of Object.entries(patch)) if (k in ENGINE_DEFAULTS && current[k] !== v) changed[k] = v;
  if (!Object.keys(changed).length) return;
  current = Object.freeze({ ...current, ...changed });
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch {}
  for (const fn of subs) fn(current, changed);
}

export function onEngineSettings(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function gradeNodes(s = current) { return (GRADES[s.grade] || GRADES.standard).nodes; }

current = Object.freeze(current);
