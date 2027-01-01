import { Engine, NetError, onEngineDownload, whyFull } from './engine.js';
import { analyse, openingName, DEPTHS } from './review.js';
import { loadOpeningNames, openingTrail } from './opening-names.js';
import { chances } from './judge.js';
import { lineChart, bindCharts } from './progress.js';
import { themeName } from './puzzles.js';
import { addConvertCards } from './convert.js';

const V = 1;
const CHOICES = ['fast', 'quick', 'standard'];
const ERR = new Set(['mistake', 'blunder', 'miss']);
const PHASES = ['opening', 'middlegame', 'endgame'];
const PAGE = 20;
const KINDS = {
  hangs: { name: 'Leaving pieces hanging', theme: 'hangingPiece', tip: 'Before each move, look at every piece the move leaves undefended, and every capture the opponent will have after it.' },
  fork: { name: 'Walking into forks', theme: 'fork', tip: 'Before you move, check the squares where an enemy knight, queen or pawn could hit two of your pieces at once, and keep your king and queen off the same lines.' },
  'loses-material': { name: 'Losing material to tactics', theme: 'pin', tip: 'In sharp positions, look at the opponent\'s checks, captures and threats after your move before you play it.' },
  'allows-mate': { name: 'Missing mating threats against you', theme: 'mateIn2', tip: 'When pieces gather near your king, ask what checks the opponent has and where your king could go.' },
  'misses-mate': { name: 'Missing mates', theme: 'mateIn2', tip: 'When the enemy king is short of squares, look at every check first, even ones that give up material.' },
  'misses-win': { name: 'Missing chances to win material', theme: 'hangingPiece', tip: 'After every opponent move, ask what it left undefended and whether you can take it.' },
  'ignores-threat': { name: 'Not seeing the opponent\'s threats', theme: 'defensiveMove', tip: 'Before choosing your move, ask what your opponent\'s last move threatens.' },
  positional: { name: 'Slow or aimless moves', theme: null, tip: 'These cost points without a tactic: look for the move that improves your worst piece, or stops the opponent\'s plan.' },
};
const TAGS = { blunder: 'blunder', mistake: 'mistake', miss: 'miss', inaccuracy: 'inaccuracy' };

const fenKey = (f) => f.split(' ').slice(0, 4).join(' ');
const fmt = (n) => Math.round(n).toLocaleString();
const plural = (n, w, ws = w + 's') => `${fmt(n)} ${n === 1 ? w : ws}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const monthText = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
const dateText = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const otherSide = (c) => (c === 'w' ? 'b' : 'w');

export function duration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'a moment';
  const min = Math.round(ms / 60000);
  if (min < 1) return 'under a minute';
  if (min < 60) return `about ${plural(min, 'minute')}`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h >= 48) return `about ${fmt(Math.round(h / 24))} days`;
  return `about ${h} h${m ? ` ${m} min` : ''}`;
}

function moveLabel(fen, san) {
  const p = fen.split(' ');
  return `${+(p[5] || 1)}${p[1] === 'b' ? '…' : '.'} ${san}`;
}

function lineText(sans) {
  return sans.map((s, i) => (i % 2 ? s : `${i / 2 + 1}. ${s}`)).join(' ');
}

function compactEvals(evals) {
  return evals.map((x) => ({ b: x.best || null, l: x.lines.map((l) => [l.cp ?? null, l.mate ?? null, (l.pv || []).slice(0, 10).join(' ')]) }));
}

export function expandEvals(ev) {
  return ev.map((x) => ({ best: x.b || undefined, lines: x.l.map(([cp, mate, pv]) => ({ cp: cp ?? undefined, mate: mate ?? undefined, pv: pv ? pv.split(' ') : [] })) }));
}

export function summarizeGame(e, res, positions, moves, nodes, names) {
  const me = e.color;
  const raw = e.raw;
  const trail = openingTrail(names, positions);
  const opening = trail?.[trail.length - 1]?.name || openingName(res.headers || {}) || e.opening || null;
  const rec = {
    id: e.id, acct: e.acct, end: e.end, nodes, v: V, at: Date.now(), me, plies: moves.length,
    res: e.res, cls: raw.time_class || null, rules: raw.rules || 'chess', opening, url: raw.url || null,
    white: raw.white?.username || 'White', black: raw.black?.username || 'Black',
    elo: me ? (me === 'w' ? raw.white?.rating : raw.black?.rating) ?? null : null,
    oppElo: me ? (me === 'w' ? raw.black?.rating : raw.white?.rating) ?? null : null,
    acc: null, oppAcc: null, counts: null, phases: null, errors: [], slips: [], clock: null, maxWin: null, convert: null, hold: null,
  };
  if (!me) return rec;
  const side = res.sides[me], opp = res.sides[otherSide(me)];
  rec.acc = side.accuracy;
  rec.oppAcc = opp.accuracy;
  rec.counts = side.counts;
  rec.phases = side.phases;
  const mine = res.per.filter((p) => p.mover === me);
  const base = /^(\d+)/.exec(raw.time_control || '')?.[1];
  const daily = rec.cls === 'daily' || /\//.test(raw.time_control || '');
  if (!daily && base && mine.some((p) => p.left != null)) {
    const clock = { low: [0, 0, 0], some: [0, 0, 0], plenty: [0, 0, 0] };
    for (const p of mine) {
      if (p.left == null) continue;
      const k = p.left < 30 || p.left < 0.1 * +base ? 'low' : p.left < 0.33 * +base ? 'some' : 'plenty';
      clock[k][0]++;
      if (ERR.has(p.tag)) { clock[k][1]++; clock[k][2] += Math.max(0, p.wb - p.wa); }
    }
    rec.clock = clock;
  }
  rec.maxWin = mine.length ? Math.round(Math.max(...mine.map((p) => p.wb))) : null;
  for (const p of mine) {
    const fen = positions[p.i];
    if (ERR.has(p.tag)) {
      const good = p.best ? [p.best] : [];
      if (p.second?.u && p.best && chances(p.before) - chances(p.second.score) < 0.05) good.push(p.second.u);
      rec.errors.push({
        i: p.i, ply: p.ply, tag: p.tag, motif: p.why?.motif || 'positional', why: p.why?.text || '', fen, u: p.u, san: p.san,
        best: p.best || null, bestSan: p.bestSan || null, good, sc: p.before, wb: Math.round(p.wb), wa: Math.round(p.wa),
        loss: Math.round(Math.max(0, p.wb - p.wa) * 10) / 10, phase: p.phase, left: p.left ?? null,
        last: p.i > 0 ? res.per[p.i - 1].u : null, label: moveLabel(fen, p.san),
      });
    }
    if (p.ply <= 30 && (ERR.has(p.tag) || p.tag === 'inaccuracy') && p.best) {
      rec.slips.push({ i: p.i, fen: fenKey(fen), u: p.u, san: p.san, bestSan: p.bestSan || null, loss: Math.round(Math.max(0, p.wb - p.wa) * 10) / 10, line: moves.slice(0, p.i).map((m) => m.s) });
    }
  }
  const score = e.res === 'win' ? 1 : e.res === 'draw' ? 0.5 : e.res === 'loss' ? 0 : null;
  if (score != null && score < 1) {
    const win = mine.find((p) => p.wb >= 85 && p.before.mate == null);
    if (win) rec.convert = { fen: positions[win.i], ply: win.ply, wb: Math.round(win.wb) };
  }
  if (score === 0) {
    const level = mine.filter((p) => p.i >= 16 && p.wb >= 35 && p.wb <= 65);
    const last = level[level.length - 1];
    if (last) rec.hold = { fen: positions[last.i], ply: last.ply, wb: Math.round(last.wb) };
  }
  return rec;
}

export function buildReport(recs) {
  const games = recs.filter((r) => r.me && r.acc != null);
  const n = games.length;
  if (!n) return null;
  const errs = [];
  for (const r of games) for (const x of r.errors) errs.push({ ...x, g: r });
  const lossAll = errs.reduce((a, x) => a + x.loss, 0) || 1;
  const kinds = new Map();
  for (const x of errs) {
    const k = KINDS[x.motif] ? x.motif : 'positional';
    const s = kinds.get(k) || { k, n: 0, loss: 0, phases: { opening: 0, middlegame: 0, endgame: 0 } };
    s.n++;
    s.loss += x.loss;
    s.phases[x.phase] = (s.phases[x.phase] || 0) + 1;
    kinds.set(k, s);
  }
  const phases = {};
  for (const ph of PHASES) {
    let moves = 0, accSum = 0, errors = 0;
    for (const r of games) { const p = r.phases?.[ph]; if (!p) continue; moves += p.moves; accSum += p.acc * p.moves; errors += p.errors; }
    const loss = errs.filter((x) => x.phase === ph).reduce((a, x) => a + x.loss, 0);
    phases[ph] = moves ? { moves, acc: accSum / moves, errors, perGame: errors / n, loss, share: loss / lossAll } : null;
  }
  const clock = { low: [0, 0, 0], some: [0, 0, 0], plenty: [0, 0, 0] };
  let timed = 0;
  for (const r of games) if (r.clock) { timed++; for (const k of Object.keys(clock)) for (let i = 0; i < 3; i++) clock[k][i] += r.clock[k][i]; }
  const tagCount = (t) => games.reduce((a, r) => a + (r.counts?.[t] || 0), 0);
  const repeated = new Map();
  for (const x of errs) {
    const key = fenKey(x.fen) + '|' + x.u;
    const e = repeated.get(key) || { key, n: 0, loss: 0, x, games: [] };
    e.n++;
    e.loss += x.loss;
    e.games.push(x.g);
    repeated.set(key, e);
  }
  const lines = new Map();
  for (const r of games) for (const s of r.slips) {
    const key = s.fen + '|' + s.u;
    const e = lines.get(key) || { key, n: 0, loss: 0, s, color: r.me };
    e.n++;
    e.loss += s.loss;
    lines.set(key, e);
  }
  const openings = new Map();
  for (const r of games) {
    if (!r.opening) continue;
    const name = r.opening.split(':')[0].trim();
    const o = openings.get(name + '|' + r.me) || { name, color: r.me, n: 0, score: 0, acc: 0 };
    o.n++;
    o.score += r.res === 'win' ? 1 : r.res === 'draw' ? 0.5 : 0;
    o.acc += r.acc;
    openings.set(name + '|' + r.me, o);
  }
  const speeds = new Map();
  for (const r of games) {
    const k = r.cls || 'other';
    const s = speeds.get(k) || { k, n: 0, acc: 0, errors: 0 };
    s.n++;
    s.acc += r.acc;
    s.errors += r.errors.length;
    speeds.set(k, s);
  }
  const winning = { games: 0, won: 0, drew: 0, lost: 0, cards: [] };
  for (const r of games) {
    if ((r.maxWin ?? 0) < 85) continue;
    winning.games++;
    if (r.res === 'win') winning.won++; else if (r.res === 'draw') winning.drew++; else if (r.res === 'loss') winning.lost++;
  }
  const months = new Map();
  for (const r of games) {
    if (!r.end) continue;
    const d = new Date(r.end);
    const k = Date.UTC(d.getFullYear(), d.getMonth(), 15);
    const m = months.get(k) || { n: 0, acc: 0 };
    m.n++;
    m.acc += r.acc;
    months.set(k, m);
  }
  const trend = [...months.entries()].sort((a, b) => a[0] - b[0]).filter(([, m]) => m.n >= 3).map(([t, m]) => [t, m.acc / m.n]);
  const ends = games.map((r) => r.end).filter(Boolean);
  const report = {
    n, errs, lossAll, kinds: [...kinds.values()].sort((a, b) => b.loss - a.loss), phases, clock: timed >= 10 ? clock : null,
    acc: mean(games.map((r) => r.acc)), oppAcc: mean(games.map((r) => r.oppAcc).filter((x) => x != null)),
    blunders: tagCount('blunder') / n, mistakes: tagCount('mistake') / n, misses: tagCount('miss') / n, inaccuracies: tagCount('inaccuracy') / n,
    repeated: [...repeated.values()].filter((e) => e.n >= 2).sort((a, b) => b.n - a.n || b.loss - a.loss),
    lines: [...lines.values()].filter((e) => e.n >= 3).sort((a, b) => b.loss - a.loss),
    openings: [...openings.values()].filter((o) => o.n >= 3).sort((a, b) => b.n - a.n),
    speeds: [...speeds.values()].sort((a, b) => b.n - a.n), winning, trend,
    first: ends.length ? Math.min(...ends) : null, last: ends.length ? Math.max(...ends) : null,
    recs: games,
  };
  report.plan = planFor(report);
  return report;
}

function planFor(rep) {
  const { n, lossAll } = rep;
  const areas = [];
  const every = (count) => (count >= n ? `${(count / n).toFixed(1)} a game` : `about one every ${Math.max(2, Math.round(n / count))} games`);
  for (const s of rep.kinds) {
    if (s.n < 3 || s.k === 'positional') continue;
    const where = PHASES.slice().sort((a, b) => s.phases[b] - s.phases[a])[0];
    areas.push({
      id: 'kind:' + s.k, kind: s.k, impact: s.loss, title: KINDS[s.k].name,
      text: `${plural(s.n, 'time')} in ${plural(n, 'game')} (${every(s.n)}), ${pct(s.loss / lossAll)} of the points you lose${s.phases[where] >= s.n / 2 ? `, mostly in the ${where}` : ''}.`,
      tip: KINDS[s.k].tip, theme: KINDS[s.k].theme,
    });
  }
  const pos = rep.kinds.find((s) => s.k === 'positional');
  if (pos && pos.n >= 5 && pos.loss / lossAll >= 0.15) areas.push({ id: 'kind:positional', kind: 'positional', impact: pos.loss * 0.8, title: KINDS.positional.name, text: `${plural(pos.n, 'mistake')} with no tactic behind them, ${pct(pos.loss / lossAll)} of the points you lose.`, tip: KINDS.positional.tip });
  const c = rep.clock;
  if (c) {
    const low = c.low, rest = [c.some[0] + c.plenty[0], c.some[1] + c.plenty[1]];
    const rl = low[0] ? low[1] / low[0] : 0, rr = rest[0] ? rest[1] / rest[0] : 0;
    if (low[0] >= 40 && low[1] >= 5 && rl > 1.5 * rr) {
      areas.push({
        id: 'clock', impact: low[2], title: 'Time trouble',
        text: `With little time left you make a mistake about every ${fmt(1 / rl)} moves, against every ${rr ? fmt(1 / rr) : 'many'} moves otherwise; ${pct(low[2] / lossAll)} of the points you lose go when the clock is low.`,
        tip: 'Spend less time on the early moves you know, keep a reserve for the critical moments, and try a longer time control while you practise.',
      });
    }
  }
  const w = rep.winning;
  const slipped = w.drew + w.lost;
  if (w.games >= 3 && slipped >= 2) {
    areas.push({
      id: 'convert', impact: (w.lost * 85 + w.drew * 35), title: 'Turning winning positions into wins',
      text: `You were clearly winning in ${plural(w.games, 'game')} and won ${fmt(w.won)} of them; ${plural(slipped, 'game')} slipped away (${fmt(w.lost)} lost, ${fmt(w.drew)} drawn).`,
      tip: 'When you\'re winning, trade pieces, take away the opponent\'s counterplay, and check their threats before grabbing more.',
    });
  }
  const op = rep.phases.opening;
  if (op && (op.share >= 0.15 || rep.lines.length >= 2)) {
    const top = rep.lines.slice(0, 3);
    areas.push({
      id: 'opening', impact: op.loss + top.reduce((a, l) => a + l.loss, 0) * 0.5, title: 'Your openings',
      text: `${pct(op.share)} of the points you lose go in the opening (accuracy ${op.acc.toFixed(0)}%)${top.length ? `, and you keep playing the same inaccurate move in ${plural(rep.lines.length, 'position')}` : ''}.`,
      tip: 'Learn the ideas behind your first ten moves, and fix the positions below where you keep going wrong.',
    });
  }
  const mid = rep.phases.middlegame, end = rep.phases.endgame;
  if (end && mid && end.moves >= 60 && end.acc < mid.acc - 4) {
    areas.push({
      id: 'endgame', impact: end.loss, title: 'Endgames',
      text: `Your accuracy drops to ${end.acc.toFixed(0)}% in endgames, against ${mid.acc.toFixed(0)}% in the middlegame; ${pct(end.share)} of the points you lose go there.`,
      tip: 'Practise the basic endgames until they\'re automatic: king activity first, then passed pawns.',
    });
  }
  return areas.sort((a, b) => b.impact - a.impact).slice(0, 5);
}

export function createMany(ctx) {
  const { $, esc, board, info, store } = ctx;
  const M = {
    acct: null, accounts: [], entries: [], reviews: new Map(), scope: store.get('manyScope', 'all'),
    depth: CHOICES.includes(store.get('manyDepth', 'fast')) ? store.get('manyDepth', 'fast') : 'fast',
    run: null, speed: store.get('manySpeed', null), calibrating: null, report: null, shown: PAGE, filter: 'all', sel: null,
    cache: new Map(), download: null, loaded: false, note: null, lock: null,
  };
  onEngineDownload((p) => { if (p.memory) return; M.download = p.failed || p.done ? null : p; if (M.run || M.calibrating) renderRun(); });

  const visible = () => !document.querySelector('[data-pane="many"]')?.hidden;
  const engineCount = () => (M.plan ? M.plan.k * (1 + 0.7 * (M.plan.threads - 1)) : Math.max(1, Math.min(6, ctx.engineSettings().searchEngines || ctx.autoEngines())));
  const net = () => ctx.engineSettings().searchNet;

  async function refresh() {
    M.accounts = await ctx.library.accountList();
    if (!M.accounts.some((a) => a.acct === M.acct)) {
      const mine = ctx.myNames().map((x) => x.toLowerCase());
      M.acct = (M.accounts.find((a) => mine.includes(a.name.toLowerCase())) || M.accounts[0])?.acct || null;
    }
    await load();
  }

  async function load() {
    M.entries = M.acct ? await ctx.library.entriesOf(M.acct) : [];
    const recs = M.acct ? await ctx.library.reviewsOf(M.acct) : [];
    M.reviews = new Map(recs.filter((r) => r.v === V).map((r) => [r.id, r]));
    M.loaded = true;
    rebuild();
  }

  const reviewable = () => M.entries.filter((e) => e.rules === 'chess' && e.color);

  function inScope() {
    const s = M.scope;
    const std = reviewable();
    if (s.startsWith('n')) return std.slice(0, +s.slice(1));
    if (s.startsWith('y')) return std.filter((e) => String(e.year) === s.slice(1));
    return std;
  }

  const nodesFor = (d) => DEPTHS[d].nodes;
  const reviewedAt = (e, nodes) => { const r = M.reviews.get(e.id); return !!r && r.nodes >= nodes; };
  const pending = () => { const nodes = nodesFor(M.depth); return inScope().filter((e) => !reviewedAt(e, nodes)); };

  function rebuild() {
    const ids = new Set(inScope().map((e) => e.id));
    M.report = buildReport([...M.reviews.values()].filter((r) => ids.has(r.id)));
  }

  function msPerPosition(nodes) {
    const s = M.speed;
    if (!s || s.net !== net()) return null;
    const over = 12;
    const nps = 150000 / Math.max(5, s.ms150 - over);
    return over + nodes / nps;
  }

  function estimate(list, depth) {
    const ms = msPerPosition(nodesFor(depth));
    if (ms == null) return null;
    const positions = list.reduce((a, e) => a + (e.plies || 60) + 1, 0) * 0.88;
    return (positions * ms) / engineCount() + list.length * 15;
  }

  async function calibrate() {
    if (M.calibrating || M.run) return;
    const sample = inScope().find((e) => (e.plies || 0) >= 30) || inScope()[0];
    if (!sample) return;
    const r = ctx.parseGame(sample.raw.pgn);
    if (!r.ok || !r.moves?.length) return;
    const fens = [10, 20, 30].map((k) => r.moves[Math.min(r.moves.length - 1, k)].fen).filter((f) => !info(f).outcome);
    if (!fens.length) return;
    const eng = new Engine('many-speed', () => ({ net: net(), threads: 1, hash: 32 }), { priority: 1 });
    M.calibrating = eng;
    renderControls();
    try {
      const warm = await eng.go(fens[0], { nodes: 5000, keep: true, relative: true });
      if (warm.stopped || M.calibrating !== eng) return;
      const t0 = performance.now();
      for (const f of fens) {
        const r = await eng.go(f, { nodes: 150000, multipv: 2, keep: true, relative: true });
        if (r.stopped || M.calibrating !== eng) return;
      }
      M.speed = { net: net(), ms150: (performance.now() - t0) / fens.length, at: Date.now() };
      store.set('manySpeed', M.speed);
    } catch {} finally {
      eng.terminate();
      if (M.calibrating === eng) M.calibrating = null;
      if (!M.run) renderControls();
    }
  }

  async function evalOne(eng, fen, nodes, inflight, net) {
    const key = fenKey(fen) + '|' + nodes;
    const hit = M.cache.get(key);
    if (hit && (!hit.net || hit.net === net)) return hit;
    if (inflight.has(key)) {
      try { return await inflight.get(key); } catch (err) { if (err?.message === 'cancelled') throw err; }
      const again = M.cache.get(key);
      if (again) return again;
    }
    const job = (async () => {
      const inf = info(fen);
      let out;
      if (inf.outcome?.kind === 'checkmate') out = { lines: [{ mate: -1, pv: [] }] };
      else if (inf.outcome) out = { lines: [{ cp: 0, pv: [] }] };
      else {
        const crashes = eng.crashes;
        const r = await eng.go(fen, { nodes, multipv: Math.min(2, inf.legal.length), keep: true, relative: true });
        if (r.stopped) throw new Error(eng.crashes > crashes ? 'skip' : 'cancelled');
        const lines = r.lines.filter((l) => l.cp != null || l.mate != null).map((l) => ({ cp: l.cp, mate: l.mate, pv: (l.pv || []).slice(0, 12) }));
        if (!lines.length) throw new Error('skip');
        out = { lines, best: r.best, net };
      }
      if (M.cache.size > 40000) M.cache.delete(M.cache.keys().next().value);
      M.cache.set(key, out);
      return out;
    })();
    inflight.set(key, job);
    try { return await job; } finally { inflight.delete(key); }
  }

  const keepAwake = (on) => ctx.keepAwake?.('many', on);
  const settle = (p, ms) => new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(null); });
  });

  async function start() {
    if (M.run || !M.acct) return;
    const list = pending();
    const note = $('manyNote');
    if (!list.length) { note.className = 'field-note good'; note.textContent = `Every game here is already reviewed at ${DEPTHS[M.depth].label} depth or deeper.`; return; }
    if (M.calibrating) { M.calibrating.terminate(); M.calibrating = null; }
    const nodes = nodesFor(M.depth), acct = M.acct;
    const run = { acct, nodes, depth: M.depth, engines: [], total: list.length, done: 0, failed: 0, skipped: 0, positions: 0, t0: performance.now(), status: 'running', est: estimate(list, M.depth), net: null, note: '' };
    M.run = run;
    const plan = await ctx.searchPlan();
    if (M.run !== run || run.status !== 'running') return;
    run.net = plan.net;
    if (plan.why && plan.why !== 'unavailable' && net() === 'full') run.note = `The full network couldn't start on this device (${whyFull(plan.why)}), so these reviews use the lite one.`;
    const engineFor = (i) => new Engine('many' + i, { net: run.net, threads: plan.threads, hash: 32 }, { strict: true, priority: 3 });
    const engines = Array.from({ length: plan.k }, (_, i) => engineFor(i));
    run.engines = engines;
    note.className = 'field-note';
    note.textContent = '';
    keepAwake(true);
    renderControls();
    renderRun();
    const extras = Promise.all([settle(ctx.loadBook(), 20000), settle(loadOpeningNames(), 20000)]);
    const live = () => M.run === run && run.status === 'running';
    const open = [], inflight = new Map(), later = [];
    let gi = 0, lastPaint = 0;
    const paint = () => {
      const now = performance.now();
      renderRun();
      if (now - lastPaint > 4000 && visible() && !$('manyOut').contains(document.activeElement)) { lastPaint = now; rebuild(); renderReport(); }
    };
    const stopSaving = (err) => {
      if (run.status !== 'running') return;
      run.status = 'error';
      run.error = /quota|space/i.test(err?.name + ' ' + err?.message) ? 'The browser ran out of room to store the reviews.' : `The reviews couldn't be saved in this browser (${err?.message || err?.name || 'storage error'}). Reload the page and press Carry on.`;
    };
    const unreadable = (e) => {
      if (run.gone) return;
      const stub = { id: e.id, acct: e.acct, v: V, nodes: 1e15, bad: true };
      if (M.acct === acct) M.reviews.set(stub.id, stub);
      ctx.library.putReviews([stub]).catch(stopSaving);
    };
    const finish = async (o) => {
      let rec = null;
      try {
        const [book, names] = await extras;
        const g = { start: o.r.start_fen, moves: o.r.moves, pgn: o.e.raw.pgn, headers: o.r.headers || {} };
        const res = analyse(g, o.evals, { book, replay: ctx.replay, legalCount: (f) => info(f).legal.length, legalMoves: (f) => info(f).legal.map((m) => m.u), names });
        res.headers = g.headers;
        rec = summarizeGame(o.e, res, o.positions, o.r.moves, nodes, names);
      } catch {
        run.failed++;
        unreadable(o.e);
      }
      if (rec && !run.gone) {
        try {
          await ctx.library.putReviews([rec], [{ id: o.e.id, acct: o.e.acct, nodes, ev: compactEvals(o.evals) }]);
          if (M.acct === acct) M.reviews.set(rec.id, rec);
        } catch (err) {
          run.skipped++;
          stopSaving(err);
        }
      }
      run.done++;
      paint();
    };
    const openNext = () => {
      while (gi < list.length) {
        const e = list[gi++];
        const r = ctx.parseGame(e.raw.pgn);
        if (!r.ok || r.error || !r.moves?.length) { run.failed++; run.done++; unreadable(e); continue; }
        const positions = [r.start_fen, ...r.moves.map((m) => m.fen)];
        const o = { e, r, positions, evals: new Array(positions.length), next: 0, left: positions.length };
        positions.forEach((f, i) => { const c = M.cache.get(fenKey(f) + '|' + nodes); if (c) { o.evals[i] = c; o.left--; } });
        if (!o.left) { later.push(finish(o)); continue; }
        open.push(o);
        return o;
      }
      return null;
    };
    const task = () => {
      for (;;) {
        for (const o of open) {
          while (o.next < o.positions.length && o.evals[o.next]) o.next++;
          if (o.next < o.positions.length) return { o, i: o.next++ };
        }
        if (!openNext()) return null;
      }
    };
    const drop = (o) => {
      if (o.closed) return;
      o.closed = true;
      open.splice(open.indexOf(o), 1);
      run.skipped++;
      run.done++;
      paint();
    };
    let lost = 0;
    await Promise.allSettled(engines.map(async (first, slot) => {
      let eng = first, swaps = 0;
      for (let t = task(); t && live(); t = task()) {
        let ev;
        try { ev = await evalOne(eng, t.o.positions[t.i], nodes, inflight, run.net); } catch (err) {
          if (!live()) return;
          t.o.next = Math.min(t.o.next, t.i);
          if (err instanceof NetError && run.net === 'full') {
            run.net = 'lite';
            run.note = `The full network couldn't start on this device (${whyFull(err.reason)}), so these reviews use the lite one.`;
          } else if (err?.message === 'skip') { drop(t.o); continue; }
          eng.terminate();
          if (++swaps <= 3 || err instanceof NetError) {
            eng = engineFor(slot);
            engines[slot] = eng;
            renderRun();
            continue;
          }
          if (++lost === engines.length) { run.status = 'error'; run.error = err?.message === 'cancelled' ? 'Stockfish kept stopping.' : err?.message || String(err); }
          return;
        }
        swaps = 0;
        if (t.o.closed) continue;
        if (!t.o.evals[t.i]) { t.o.evals[t.i] = ev; t.o.left--; }
        run.positions++;
        if (t.o.left === 0) {
          t.o.closed = true;
          open.splice(open.indexOf(t.o), 1);
          await finish(t.o);
        } else if (run.positions % 8 === 0) renderRun();
      }
    }));
    await Promise.allSettled(later);
    for (const eng of engines) eng.terminate();
    keepAwake(false);
    if (M.run !== run) return;
    if (run.status === 'running') run.status = run.done >= run.total ? 'done' : 'stopped';
    M.run = null;
    M.last = run;
    rebuild();
    renderAll();
  }

  function stop() {
    const run = M.run;
    if (!run) return;
    run.status = 'stopped';
    for (const e of run.engines) e.terminate();
  }

  function scopeOptions() {
    const std = reviewable();
    const years = [...new Set(std.map((e) => e.year).filter(Boolean))].sort((a, b) => b - a);
    const opts = [['all', `All ${plural(std.length, 'game')}`]];
    for (const k of [100, 500, 1000, 2000]) if (std.length > k) opts.push(['n' + k, `The newest ${fmt(k)}`]);
    for (const y of years) opts.push(['y' + y, `${y} (${fmt(std.filter((e) => e.year === y).length)})`]);
    if (!opts.some(([v]) => v === M.scope)) M.scope = 'all';
    return opts;
  }

  function renderControls() {
    const has = M.accounts.length > 0;
    $('manyPick').hidden = !has;
    $('manyEmpty').hidden = has || !M.loaded;
    const acctSel = $('manyAcct');
    acctSel.innerHTML = M.accounts.map((a) => `<option value="${esc(a.acct)}">${esc(a.name)} · ${esc(a.site)} · ${plural(a.games, 'game')}</option>`).join('');
    if (M.acct) acctSel.value = M.acct;
    acctSel.disabled = !!M.run;
    if (!has) { $('manyGo').hidden = true; $('manyEstimate').textContent = ''; return; }
    $('manyScope').innerHTML = scopeOptions().map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('');
    $('manyScope').value = M.scope;
    $('manyScope').disabled = !!M.run;
    const list = inScope();
    const nodes = nodesFor(M.depth);
    const done = list.filter((e) => reviewedAt(e, nodes)).length;
    const bad = list.filter((e) => M.reviews.get(e.id)?.bad).length;
    const left = list.length - done;
    $('manyDepth').innerHTML = CHOICES.map((d) => {
      const todo = list.filter((e) => !reviewedAt(e, nodesFor(d)));
      const est = estimate(todo, d);
      return `<option value="${d}">${DEPTHS[d].label}${!todo.length ? ' · done' : est != null ? ` · ${shortTime(est)}` : ''}</option>`;
    }).join('');
    $('manyDepth').value = M.depth;
    $('manyDepth').disabled = !!M.run;
    const go = $('manyGo');
    go.hidden = !!M.run || !left;
    go.disabled = !left;
    go.textContent = !left ? 'All reviewed' : done ? `Carry on: ${plural(left, 'game')} to go` : `Review ${plural(left, 'game')}`;
    $('manyStop').hidden = !M.run;
    const est = estimate(list.filter((e) => !reviewedAt(e, nodes)), M.depth);
    const k = M.plan?.k || Math.round(engineCount());
    const el = $('manyEstimate');
    el.className = 'field-note';
    const who = M.accounts.find((x) => x.acct === M.acct)?.name || 'this player';
    if (!list.length) el.textContent = M.entries.length ? `None of these ${plural(M.entries.length, 'game')} has ${who} playing standard chess, so there's nothing to review here.` : '';
    else if (!left) el.textContent = M.last?.status === 'done' ? '' : `All ${plural(list.length - bad, 'game')} here are reviewed at ${DEPTHS[M.depth].label} depth or deeper.${bad ? ` ${plural(bad, 'game')} couldn't be read.` : ''}`;
    else if (M.calibrating) el.textContent = 'Timing Stockfish on this computer to estimate how long this takes…';
    else if (est == null) el.textContent = `${plural(left, 'game')} to review.`;
    else {
      const big = est > 3 * 3600000;
      el.textContent = `${done - bad ? `${fmt(done - bad)} of ${fmt(list.length)} already reviewed. ` : ''}Reviewing ${plural(left, 'game')} at ${DEPTHS[M.depth].label} depth takes ${duration(est)} here (${plural(k, 'copy', 'copies')} of Stockfish at once${M.plan?.threads > 1 ? `, ${M.plan.threads} threads` : ''}).${M.plan?.why && M.plan.why !== 'unavailable' && net() === 'full' ? ` The full network isn't starting here right now (${whyFull(M.plan.why)}), so the lite one does the work.` : ''} There's no limit on games: more just takes longer, you can stop and carry on any time, and the plan fills in as games finish.${big ? ' Fast is plenty for finding mistakes.' : ''}`;
    }
  }

  function shortTime(ms) {
    const min = ms / 60000;
    if (min < 1) return '< 1 min';
    if (min < 60) return `~${Math.round(min)} min`;
    const h = min / 60;
    return `~${h < 10 ? h.toFixed(1).replace(/\.0$/, '') : Math.round(h)} h`;
  }

  function renderRun() {
    const box = $('manyRun');
    const run = M.run;
    $('manyBar').hidden = !run;
    if (!run) {
      const last = M.last;
      box.className = 'field-note' + (last?.status === 'error' ? ' bad' : '');
      box.textContent = !last ? '' : last.status === 'error' ? `Stopped: ${last.error}` : last.status === 'stopped' ? `Stopped after ${plural(last.done, 'game')}. Press Carry on to go on from there.` : `Done: ${plural(last.done - last.failed - last.skipped, 'game')} reviewed${last.failed ? `; ${fmt(last.failed)} couldn't be read` : ''}${last.skipped ? `; ${fmt(last.skipped)} left for next time because Stockfish stopped on ${last.skipped === 1 ? 'it' : 'them'}` : ''} in ${duration(performance.now() - last.t0).replace(/^about /, '')}.`;
      return;
    }
    const secs = (performance.now() - run.t0) / 1000;
    const rate = run.done / Math.max(1, secs);
    const left = run.total - run.done;
    const eta = run.done >= 3 ? (left / rate) * 1000 : run.est;
    const share = run.total ? run.done / run.total : 0;
    $('manyBar').firstElementChild.style.width = `${Math.round(share * 100)}%`;
    box.className = 'field-note';
    if (M.download && run.done === 0 && run.net === 'full') {
      const d = M.download, mb = (x) => Math.round((x || 0) / 1048576);
      box.textContent = `Downloading Stockfish's full network first: ${mb(d.loaded)} of ${mb(d.total)} MB. It's kept in this browser, so this only happens once.`;
      return;
    }
    const note = run.note ? `${run.note} ` : '';
    if (!run.positions) { box.textContent = `${note}Starting Stockfish…`; return; }
    box.textContent = `${note}Reviewed ${fmt(run.done)} of ${plural(run.total, 'game')} (${pct(share)})${eta != null ? ` · ${duration(eta)} left` : ''} · ${fmt(run.positions)} positions looked at · ${plural(run.engines.length, 'engine')}${run.engines.length === 1 && M.plan?.threads > 1 ? ` with ${M.plan.threads} threads` : ''}. Keep this page open; you can use the rest of the app meanwhile.`;
  }

  function kindName(k) { return KINDS[k]?.name || k; }

  function planHtml(rep) {
    if (!rep.plan.length) return '<p class="field-note">No pattern stands out yet: review more games for a plan.</p>';
    return `<ol class="mn-plan">${rep.plan.map((a) => {
      const acts = [];
      if (a.theme) acts.push(`<button data-mn="theme" data-v="${esc(a.theme)}">Practise ${esc(themeName(a.theme).toLowerCase())} puzzles</button>`);
      if (a.kind) acts.push(`<button data-mn="cards" data-v="kind:${esc(a.kind)}">Add these positions to My mistakes</button><button data-mn="filter" data-v="kind:${esc(a.kind)}">List them below</button>`);
      if (a.id === 'convert') acts.push('<button data-mn="convert">Practise converting them</button>');
      if (a.id === 'opening') acts.push('<button data-mn="openings">Opening trainer</button><button data-mn="filter" data-v="phase:opening">List them below</button>');
      if (a.id === 'endgame') acts.push('<button data-mn="lessons">Endgame lessons</button><button data-mn="filter" data-v="phase:endgame">List them below</button>');
      if (a.id === 'clock') acts.push('<button data-mn="filter" data-v="clock">List them below</button>');
      return `<li><h4>${esc(a.title)}</h4><p>${esc(a.text)}</p><p class="muted">${esc(a.tip)}</p><div class="row">${acts.join('')}</div></li>`;
    }).join('')}</ol>`;
  }

  function filteredErrors(rep) {
    const f = M.filter;
    let list = rep.errs;
    if (f.startsWith('kind:')) list = list.filter((x) => (KINDS[x.motif] ? x.motif : 'positional') === f.slice(5));
    else if (f.startsWith('phase:')) list = list.filter((x) => x.phase === f.slice(6));
    else if (f.startsWith('tag:')) list = list.filter((x) => x.tag === f.slice(4));
    else if (f === 'clock') list = list.filter((x) => x.left != null && x.left < 30);
    const reps = new Map(rep.repeated.map((e) => [e.key, e.n]));
    const keyOf = (x) => fenKey(x.fen) + '|' + x.u;
    const seen = new Set();
    list = list.filter((x) => (f !== 'repeated' || reps.has(keyOf(x))) && !seen.has(keyOf(x)) && seen.add(keyOf(x)));
    return list.map((x) => ({ x, times: reps.get(keyOf(x)) || 1 })).sort((a, b) => b.times - a.times || b.x.loss - a.x.loss);
  }

  function filterOptions(rep) {
    const count = (fn) => rep.errs.filter(fn).length;
    const opts = [['all', `All mistakes (${fmt(rep.errs.length)})`]];
    if (rep.repeated.length) opts.push(['repeated', `Ones you made more than once (${fmt(rep.repeated.length)})`]);
    for (const s of rep.kinds) opts.push(['kind:' + s.k, `${kindName(s.k)} (${fmt(s.n)})`]);
    for (const ph of PHASES) { const c = count((x) => x.phase === ph); if (c) opts.push(['phase:' + ph, `In the ${ph} (${fmt(c)})`]); }
    for (const t of ['blunder', 'mistake', 'miss']) { const c = count((x) => x.tag === t); if (c) opts.push(['tag:' + t, `${t[0].toUpperCase() + t.slice(1)}s only (${fmt(c)})`]); }
    const low = count((x) => x.left != null && x.left < 30);
    if (low) opts.push(['clock', `With under 30 seconds left (${fmt(low)})`]);
    if (!opts.some(([v]) => v === M.filter)) M.filter = 'all';
    return opts;
  }

  function mistakesHtml(rep) {
    const list = filteredErrors(rep);
    const items = list.slice(0, M.shown).map(({ x, times }, n) => {
      const g = x.g;
      const opp = g.me === 'w' ? g.black : g.white;
      const sel = M.sel && M.sel.id === g.id && M.sel.i === x.i;
      const marks = {};
      if (x.best && x.best !== x.u) { marks[x.best.slice(0, 2)] = 'good'; marks[x.best.slice(2, 4)] = 'good'; }
      marks[x.u.slice(0, 2)] = 'bad';
      marks[x.u.slice(2, 4)] = 'bad';
      const board = ctx.miniBoard(x.fen, { orientation: g.me === 'b' ? 'black' : 'white', size: 112, marks });
      return `<li class="mn-item${sel ? ' sel' : ''}"><div class="mn-mini">${board}</div><div class="mn-body">
        <p class="mn-head"><b>${esc(x.label)}${x.tag === 'blunder' ? '??' : '?'}</b> <span class="muted small">${esc(TAGS[x.tag] || x.tag)} · ${g.me === 'w' ? 'as White' : 'as Black'} vs ${esc(opp)} · ${esc(dateText(g.end))}${times > 1 ? ` · <b class="mn-times">played ${fmt(times)} times</b>` : ''}</span></p>
        <p class="small">${esc(x.why || 'It gives away part of your advantage.')}${x.bestSan ? ` Better was <b>${esc(moveLabel(x.fen, x.bestSan))}</b>.` : ''}</p>
        <div class="row"><button data-mn="show" data-id="${esc(g.id)}" data-i="${x.i}">Show on the board</button><button data-mn="open" data-id="${esc(g.id)}" data-i="${x.i}">Open in Review</button></div></div></li>`;
    }).join('');
    const more = list.length - M.shown;
    return `<section class="pg-sec"><h3 class="rv-h">Learn from the mistakes</h3>
      <p class="field-note">Your mistakes, misses and blunders from these games, the ones you keep repeating first, then the most costly.</p>
      <div class="mn-tools"><select id="manyFilter" aria-label="Which mistakes">${filterOptions(rep).map(([v, t]) => `<option value="${esc(v)}"${v === M.filter ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>
      <button data-mn="cards" data-v="${esc(M.filter)}"${list.length ? '' : ' disabled'}>Add ${list.length > 50 ? 'the first 50' : `these ${fmt(list.length)}`} to My mistakes</button></div>
      <ol class="mn-list">${items}</ol>
      ${more > 0 ? `<div class="row"><button data-mn="more">Show ${fmt(Math.min(PAGE, more))} more</button></div>` : ''}</section>`;
  }

  function tablesHtml(rep) {
    const rows = PHASES.filter((ph) => rep.phases[ph]).map((ph) => {
      const p = rep.phases[ph];
      return `<tr><th scope="row">${ph[0].toUpperCase() + ph.slice(1)}</th><td>${p.acc.toFixed(0)}%</td><td>${p.perGame.toFixed(2)}</td><td>${pct(p.share)}</td></tr>`;
    }).join('');
    const phases = `<table class="rv-table pg-table"><thead><tr><th></th><th>Accuracy</th><th>Mistakes a game</th><th>Share of points lost</th></tr></thead><tbody>${rows}</tbody></table>`;
    const kinds = `<table class="rv-table pg-table"><thead><tr><th>Kind of mistake</th><th>Times</th><th>Share of points lost</th></tr></thead><tbody>${rep.kinds.map((s) => `<tr><th scope="row"><button class="linkish" data-mn="filter" data-v="kind:${esc(s.k)}">${esc(kindName(s.k))}</button></th><td>${fmt(s.n)}</td><td>${pct(s.loss / rep.lossAll)}</td></tr>`).join('')}</tbody></table>`;
    let clock = '';
    if (rep.clock) {
      const c = rep.clock, names = { plenty: 'Plenty of time (a third or more left)', some: 'Some time', low: 'Low (under 10%, or 30 s)' };
      clock = `<h3 class="rv-h">On the clock</h3><table class="rv-table pg-table"><thead><tr><th>Time left</th><th>Your moves</th><th>A mistake every</th></tr></thead><tbody>${['plenty', 'some', 'low'].filter((k) => c[k][0]).map((k) => `<tr><th scope="row">${names[k]}</th><td>${fmt(c[k][0])}</td><td>${c[k][1] ? `${fmt(c[k][0] / c[k][1])} moves` : '–'}</td></tr>`).join('')}</tbody></table>`;
    }
    const speeds = rep.speeds.length > 1 ? `<h3 class="rv-h">By speed</h3><table class="rv-table pg-table"><thead><tr><th></th><th>Games</th><th>Accuracy</th><th>Mistakes a game</th></tr></thead><tbody>${rep.speeds.map((s) => `<tr><th scope="row">${esc(s.k[0].toUpperCase() + s.k.slice(1))}</th><td>${fmt(s.n)}</td><td>${(s.acc / s.n).toFixed(0)}%</td><td>${(s.errors / s.n).toFixed(2)}</td></tr>`).join('')}</tbody></table>` : '';
    const op = rep.openings.slice(0, 8);
    const openings = op.length ? `<h3 class="rv-h">Your openings</h3><table class="rv-table pg-table"><thead><tr><th>Opening</th><th>Games</th><th>Score</th><th>Accuracy</th></tr></thead><tbody>${op.map((o) => `<tr><th scope="row">${esc(o.name)} <span class="muted small">as ${o.color === 'w' ? 'White' : 'Black'}</span></th><td>${fmt(o.n)}</td><td>${pct(o.score / o.n)}</td><td>${(o.acc / o.n).toFixed(0)}%</td></tr>`).join('')}</tbody></table>` : '';
    const lines = rep.lines.slice(0, 6);
    const linesHtml = lines.length ? `<h3 class="rv-h">Positions you keep getting wrong in the opening</h3><ul class="pg-notes">${lines.map((l) => `<li>After ${esc(lineText(l.s.line) || 'the start')}, you've played <b>${esc(l.s.san)}</b> in ${plural(l.n, 'game')}${l.s.bestSan ? `; Stockfish prefers <b>${esc(l.s.bestSan)}</b>` : ''} <span class="muted">(about ${fmt(l.loss / l.n)}% lost each time)</span>.</li>`).join('')}</ul>` : '';
    const w = rep.winning;
    const win = w.games ? `<h3 class="rv-h">Winning positions</h3><p class="field-note">You were clearly winning (85% or more) in ${plural(w.games, 'game')}: you won ${fmt(w.won)}, drew ${fmt(w.drew)} and lost ${fmt(w.lost)}.${w.drew + w.lost ? ' <button class="linkish" data-mn="convert">Practise converting them</button>.' : ''}</p>` : '';
    return `<section class="pg-sec"><h3 class="rv-h">Where the points go</h3>${kinds}<h3 class="rv-h">By phase</h3>${phases}${clock}${speeds}${openings}${linesHtml}${win}</section>`;
  }

  function renderReport() {
    const out = $('manyOut');
    const rep = M.report;
    if (!rep) {
      out.innerHTML = M.accounts.length && M.loaded ? '<p class="field-note">The training plan appears here once some games are reviewed.</p>' : '';
      return;
    }
    const span = rep.first ? `${monthText(rep.first)} to ${monthText(rep.last)}` : '';
    const trend = rep.trend.length >= 2 ? lineChart('mnAcc', [{ name: 'Accuracy', slot: 1, points: rep.trend }], { height: 160, label: 'Your average accuracy, month by month', xFmt: monthText, yFmt: (y) => `${Math.round(y)}%` }) : '';
    const head = `<section class="pg-sec"><h3 class="rv-h">Your training plan</h3>
      <p class="field-note">From ${plural(rep.n, 'reviewed game')}${span ? `, ${span}` : ''}. Average accuracy <b>${rep.acc.toFixed(1)}</b>${rep.oppAcc != null ? ` (your opponents: ${rep.oppAcc.toFixed(1)})` : ''}; a game has ${rep.blunders.toFixed(2)} blunders, ${rep.mistakes.toFixed(2)} mistakes and ${rep.misses.toFixed(2)} misses on average.</p>
      ${trend}<h3 class="rv-h">Focus on these, in this order</h3>${planHtml(rep)}</section>`;
    out.innerHTML = head + tablesHtml(rep) + mistakesHtml(rep);
    bindCharts(out, { xFmt: monthText, yFmt: (y) => `${y.toFixed(1)}%` });
  }

  function renderAll() {
    renderControls();
    renderRun();
    renderReport();
  }

  function selected() {
    if (!M.sel || !M.report) return null;
    return M.report.errs.find((x) => x.g.id === M.sel.id && x.i === M.sel.i) || null;
  }

  function renderBoard() {
    board.mode = 'view';
    board.setLegal(null);
    board.setMarks({});
    const x = selected();
    if (!x) {
      board.setFen(ctx.startFen);
      board.root?.classList.add('idle');
      ctx.status(M.report ? 'Pick a mistake to see it here' : 'Your mistakes show up here');
      return;
    }
    board.setFen(x.fen, { lastMove: x.last ? [x.last.slice(0, 2), x.last.slice(2, 4)] : null, check: info(x.fen).check });
    const arrows = [{ from: x.u.slice(0, 2), to: x.u.slice(2, 4), cls: 'a-threat' }];
    if (x.best && x.best !== x.u) arrows.push({ from: x.best.slice(0, 2), to: x.best.slice(2, 4), cls: 'a-hint' });
    board.setArrows(arrows);
    ctx.status(`${x.label} was a ${TAGS[x.tag] || x.tag}${x.bestSan ? `; ${moveLabel(x.fen, x.bestSan)} was better (green)` : ''}`);
  }

  function cardsFor(v) {
    const rep = M.report;
    if (!rep) return [];
    const prev = M.filter;
    M.filter = v || 'all';
    const list = filteredErrors(rep).slice(0, 50);
    M.filter = prev;
    return list.filter(({ x }) => x.best).map(({ x }) => ({
      fen: x.fen, playedUci: x.u, played: x.san, best: x.best, bestSan: x.bestSan, good: x.good?.length ? x.good : [x.best],
      bestScore: x.sc, loss: x.loss, tag: x.tag === 'miss' ? 'mistake' : x.tag, game: x.g.url || null, title: `${x.g.white} – ${x.g.black}`,
      move: x.label, side: x.g.me, last: x.last,
    }));
  }

  function practiseConvert() {
    const rep = M.report;
    if (!rep) return;
    const recs = rep.recs.filter((r) => r.convert || r.hold).sort((a, b) => b.end - a.end).slice(0, 40);
    const cards = [];
    for (const r of recs) {
      const title = `${r.white} – ${r.black}`;
      if (r.convert) cards.push({ id: `${r.url || r.id}|${r.convert.ply}|convert`, kind: 'convert', fen: r.convert.fen, side: r.me, ply: r.convert.ply, wb: r.convert.wb, title, url: r.url });
      if (r.hold) cards.push({ id: `${r.url || r.id}|${r.hold.ply}|hold`, kind: 'hold', fen: r.hold.fen, side: r.me, ply: r.hold.ply, wb: r.hold.wb, title, url: r.url });
    }
    const n = addConvertCards(cards);
    ctx.toast(n ? `Added ${plural(n, 'position')} to Train → From your games` : 'Those positions are already in Train');
    ctx.openLesson('convert', 'convert');
  }

  async function openInReview(id, i) {
    const e = M.entries.find((x) => x.id === id);
    if (!e) return;
    const r = M.reviews.get(id);
    const ev = await ctx.library.evalsOf(id);
    const depth = r ? Object.keys(DEPTHS).find((d) => DEPTHS[d].nodes === r.nodes) : null;
    ctx.openGame(e.raw, 'review', { ply: i + 1, depth, evals: ev ? expandEvals(ev) : null, view: 'moves' });
  }

  function onClick(ev) {
    const b = ev.target.closest('[data-mn]');
    if (!b || b.disabled) return;
    const a = b.dataset.mn, v = b.dataset.v;
    if (a === 'theme') ctx.practiseTheme(v);
    else if (a === 'filter') { M.filter = v; M.shown = PAGE; renderReport(); const sel = $('manyFilter'); sel?.focus({ preventScroll: true }); }
    else if (a === 'cards') {
      const cards = cardsFor(v);
      const n = cards.length ? ctx.addMistakes(cards) : 0;
      ctx.toast(n ? `Added ${plural(n, 'position')} to Puzzles → My mistakes` : 'Those positions are already in My mistakes');
      if (n) ctx.gotoMistakes();
    } else if (a === 'convert') practiseConvert();
    else if (a === 'openings') ctx.openLesson('openings');
    else if (a === 'lessons') ctx.openLesson('list');
    else if (a === 'more') { M.shown += PAGE; renderReport(); }
    else if (a === 'show') {
      M.sel = { id: b.dataset.id, i: +b.dataset.i };
      const g = M.report?.recs.find((r) => r.id === M.sel.id);
      if (g?.me) ctx.setOrientation(g.me === 'b' ? 'black' : 'white');
      renderReport(); ctx.render();
      const x = g?.errors.find((e) => e.i === M.sel.i);
      const sel = { ...M.sel };
      ctx.showBoard?.({ title: x ? `${x.label}${x.tag === 'blunder' ? '??' : '?'} · vs ${g.me === 'w' ? g.black : g.white}` : '', actions: [{ label: 'Open in Review', primary: true, run: () => openInReview(sel.id, sel.i) }] });
    }
    else if (a === 'open') openInReview(b.dataset.id, +b.dataset.i);
  }

  async function addFiles(files) {
    if (!files.length) return;
    const note = $('manyNote');
    note.className = 'field-note';
    note.textContent = `Reading ${plural(files.length, 'file')}…`;
    const r = await ctx.library.addFiles(files);
    if (r.error) { note.className = 'field-note bad'; note.textContent = `Couldn't read that: ${r.error}`; return; }
    if (!r.seen) { note.className = 'field-note warn'; note.textContent = 'No games found there. Pick PGN files, zips of PGN files, or a backup from My games.'; return; }
    const top = r.owners.sort((a, b) => b.seen - a.seen)[0];
    note.className = 'field-note good';
    note.textContent = `Read ${plural(r.seen, 'game')} (${fmt(r.fresh)} new) and saved them in My games${top ? ` under ${top.name}` : ''}.${r.skipped?.length ? ` Skipped ${plural(r.skipped.length, 'file')} that weren't games.` : ''}`;
    if (top) M.acct = top.acct;
    await refresh();
    renderAll();
    if (!M.speed || M.speed.net !== net()) calibrate();
  }

  async function onShow() {
    M.plan = await ctx.searchPlan();
    await refresh();
    renderAll();
    ctx.render();
    if (M.accounts.length && (!M.speed || M.speed.net !== net() || Date.now() - M.speed.at > 30 * 86400000)) calibrate();
  }

  function bind() {
    $('manyAcct').addEventListener('change', async (e) => { M.acct = e.target.value; M.sel = null; M.shown = PAGE; await load(); renderAll(); ctx.render(); });
    $('manyScope').addEventListener('change', (e) => { M.scope = e.target.value; store.set('manyScope', M.scope); M.shown = PAGE; rebuild(); renderAll(); });
    $('manyDepth').addEventListener('change', (e) => { M.depth = e.target.value; store.set('manyDepth', M.depth); renderControls(); });
    $('manyGo').addEventListener('click', start);
    $('manyStop').addEventListener('click', stop);
    $('manyAdd').addEventListener('click', () => $('manyFile').click());
    $('manyFile').addEventListener('change', (e) => { const files = [...(e.target.files || [])]; e.target.value = ''; addFiles(files); });
    $('manyOut').addEventListener('click', onClick);
    $('manyOut').addEventListener('change', (e) => { if (e.target.id === 'manyFilter') { M.filter = e.target.value; M.shown = PAGE; renderReport(); $('manyFilter')?.focus({ preventScroll: true }); } });
    const pane = document.querySelector('[data-pane="many"]');
    pane.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); pane.classList.add('drop'); } });
    pane.addEventListener('dragleave', (e) => { if (!pane.contains(e.relatedTarget)) pane.classList.remove('drop'); });
    pane.addEventListener('drop', (e) => { e.preventDefault(); pane.classList.remove('drop'); addFiles([...(e.dataTransfer?.files || [])]); });
    ctx.library.onChange(() => {
      const run = M.run;
      if (run) {
        ctx.library.accountList().then((list) => {
          if (M.run !== run || list.some((x) => x.acct === run.acct)) return;
          run.gone = true;
          stop();
          run.status = 'error';
          run.error = 'Those games were removed from this browser.';
        }).catch(() => {});
        return;
      }
      if (visible()) refresh().then(renderAll).catch(() => {});
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && M.run) keepAwake(true); });
  }

  const choose = (acct) => { if (!M.run && acct) { M.acct = acct; M.sel = null; M.shown = PAGE; } };

  return { bind, onShow, renderBoard, choose, state: M, stop, buildReport };
}
