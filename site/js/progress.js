import { chesscomHistory, pgnHeaders } from './imports.js';
import { openingName, reviewHistory } from './review.js';
import { puzzleState, themeName } from './puzzles.js';
import { loadBook } from './book.js';
import { lichessSession, puzzleDashboard } from './lichess.js';

const CLASSES = ['bullet', 'blitz', 'rapid', 'daily'];
const DRAWS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const pct = (x) => `${Math.round(x * 100)}%`;

export function openingFamily(name) {
  if (!name) return null;
  const w = name.split(/\s+/);
  const k = w.findIndex((x) => /^(Defense|Defence|Opening|Game|Gambit|Attack|System)$/i.test(x));
  return (k >= 0 ? w.slice(0, k + 1) : w.slice(0, 3)).join(' ');
}

export function summarize(games, username) {
  const me = username.toLowerCase();
  const rows = [];
  for (const g of games) {
    if ((g.rules || 'chess') !== 'chess') continue;
    const white = g.white?.username?.toLowerCase() === me;
    const black = g.black?.username?.toLowerCase() === me;
    if (!white && !black) continue;
    const mine = white ? g.white : g.black;
    const theirs = white ? g.black : g.white;
    const res = mine.result;
    if (!res || res === 'unknown') continue;
    const score = res === 'win' ? 1 : DRAWS.has(res) ? 0.5 : 0;
    const pgn = g.pgn || '';
    const cut = pgn.search(/\n\s*\n/);
    const h = pgnHeaders(cut > 0 ? pgn.slice(0, cut) : pgn);
    rows.push({
      t: (g.end_time || 0) * 1000, cls: g.time_class, color: white ? 'w' : 'b', rating: mine.rating, opp: theirs.rating,
      score, res, oppRes: theirs.result, opening: openingFamily(openingName(h)),
      acc: g.accuracies ? (white ? g.accuracies.white : g.accuracies.black) : null, url: g.url, pgn: g.pgn || '',
    });
  }
  const byClass = {};
  const rated = (r) => Number.isFinite(r.rating) && r.rating > 0;
  for (const c of [...CLASSES, 'other']) {
    const list = rows.filter((r) => (c === 'other' ? !CLASSES.includes(r.cls) : r.cls === c));
    if (!list.length) continue;
    const dated = list.filter((r) => rated(r) && r.t > 0).sort((a, b) => a.t - b.t);
    const rt = list.filter(rated);
    byClass[c] = {
      games: list.length, w: list.filter((r) => r.score === 1).length, d: list.filter((r) => r.score === 0.5).length,
      l: list.filter((r) => r.score === 0).length,
      first: dated[0]?.rating ?? rt[0]?.rating ?? null, last: dated[dated.length - 1]?.rating ?? rt[rt.length - 1]?.rating ?? null,
      peak: rt.length ? Math.max(...rt.map((r) => r.rating)) : null, points: c === 'other' ? [] : dated.map((r) => [r.t, r.rating]),
    };
  }
  const openings = new Map();
  for (const r of rows) {
    if (!r.opening) continue;
    const o = openings.get(r.opening) || { name: r.opening, w: { n: 0, s: 0 }, b: { n: 0, s: 0 } };
    o[r.color].n++;
    o[r.color].s += r.score;
    openings.set(r.opening, o);
  }
  const losses = rows.filter((r) => r.score === 0);
  const withAcc = rows.filter((r) => r.acc != null);
  return {
    rows, byClass, openings: [...openings.values()].sort((a, b) => b.w.n + b.b.n - (a.w.n + a.b.n)),
    timeLosses: losses.filter((r) => r.res === 'timeout').length, losses: losses.length,
    timeWins: rows.filter((r) => r.score === 1 && r.oppRes === 'timeout').length,
    acc: withAcc.length ? { n: withAcc.length, mean: withAcc.reduce((a, r) => a + r.acc, 0) / withAcc.length } : null,
  };
}

export function rhythm(all) {
  const rows = all.filter((r) => r.t > 0);
  const slot = (h) => (h < 6 ? 'Night (0–6)' : h < 12 ? 'Morning (6–12)' : h < 18 ? 'Afternoon (12–18)' : 'Evening (18–24)');
  const by = (f) => {
    const m = new Map();
    for (const r of rows) { const k = f(r); const e = m.get(k) || { n: 0, s: 0 }; e.n++; e.s += r.score; m.set(k, e); }
    return m;
  };
  const times = by((r) => slot(new Date(r.t).getHours()));
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
  const days = by((r) => weekday.format(r.t));
  let run = 0;
  const after = { 0: { n: 0, s: 0 }, 1: { n: 0, s: 0 }, 2: { n: 0, s: 0 } };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], prev = rows[i - 1];
    if (!prev || r.t - prev.t > 2 * 3600 * 1000) run = 0;
    const k = Math.min(2, run);
    after[k].n++; after[k].s += r.score;
    run = r.score === 0 ? run + 1 : 0;
  }
  return { times, days, after };
}

export async function theory(rows, parse) {
  const book = await loadBook();
  if (!book) return null;
  const byOpening = new Map();
  const leaves = new Map();
  let total = 0, n = 0, i = 0;
  for (const r of rows) {
    if (++i % 150 === 0) await new Promise((res) => setTimeout(res, 0));
    const p = parse(r.pgn);
    if (!p) continue;
    let fen = p.start_fen, k = 0;
    for (; k < Math.min(p.moves.length, book.plies); k++) {
      const m = p.moves[k];
      if (!book.moves(fen).some((x) => x.u === m.u && x.n >= 2)) break;
      fen = m.fen;
    }
    const yourMove = (k % 2 === 0) === (r.color === 'w');
    if (k < p.moves.length && yourMove) {
      const key = `${fen.split(' ').slice(0, 4).join(' ')}|${p.moves[k].u}`;
      const e = leaves.get(key) || { n: 0, s: 0, line: p.moves.slice(0, k + 1).map((m) => m.s), fen, move: p.moves[k].s };
      e.n++; e.s += r.score;
      leaves.set(key, e);
    }
    total += k; n++;
    if (r.opening) { const e = byOpening.get(r.opening) || { n: 0, plies: 0 }; e.n++; e.plies += k; byOpening.set(r.opening, e); }
  }
  return { avg: n ? total / n : 0, byOpening, leaves: [...leaves.values()].sort((a, b) => b.n - a.n) };
}

const MOTIF_NAMES = { hangs: 'Left a piece hanging', fork: 'Allowed a fork', 'loses-material': 'Lost material to a tactic', 'allows-mate': 'Allowed mate', 'misses-mate': 'Missed a mate', 'misses-win': 'Missed a win of material', 'ignores-threat': 'Ignored a threat', positional: 'Positional or long-term' };
const MOTIF_THEME = { hangs: 'hangingPiece', fork: 'fork', 'loses-material': 'hangingPiece', 'allows-mate': 'mateIn2', 'misses-mate': 'mateIn2', 'misses-win': 'hangingPiece', 'ignores-threat': 'defensiveMove' };

export function lineChart(id, series, { height = 200, xFmt = (x) => String(x), yFmt = (y) => String(Math.round(y)), label = '' } = {}) {
  const W = 440, H = height, padL = 40, padR = 88, padT = 10, padB = 22;
  const all = series.flatMap((s) => s.points);
  if (!all.length) return '';
  let x0 = Math.min(...all.map((p) => p[0])), x1 = Math.max(...all.map((p) => p[0]));
  if (x1 === x0) x1 = x0 + 1;
  let y0 = Math.min(...all.map((p) => p[1])), y1 = Math.max(...all.map((p) => p[1]));
  const span = Math.max(40, y1 - y0);
  const step = span > 600 ? 200 : span > 250 ? 100 : span > 100 ? 50 : 20;
  y0 = Math.floor((y0 - span * 0.06) / step) * step;
  y1 = Math.ceil((y1 + span * 0.06) / step) * step;
  const X = (x) => padL + ((x - x0) / (x1 - x0)) * (W - padL - padR);
  const Y = (y) => padT + (1 - (y - y0) / (y1 - y0)) * (H - padT - padB);
  let grid = '';
  for (let v = y0; v <= y1; v += step) grid += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${Y(v)}" y2="${Y(v)}"/><text class="ax" x="${padL - 6}" y="${Y(v)}" text-anchor="end" dominant-baseline="central">${yFmt(v)}</text>`;
  const xt = [x0, (x0 + x1) / 2, x1];
  const xticks = xt.map((v, i) => `<text class="ax" x="${X(v)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}">${xFmt(v)}</text>`).join('');
  const ends = series.map((s) => ({ s, y: Y(s.points[s.points.length - 1][1]) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
  const lines = series.map((s) => {
    const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ');
    const lp = s.points[s.points.length - 1];
    return `<path class="ln s${s.slot}" d="${d}"/>${s.points.length === 1 ? `<circle class="pt s${s.slot}" cx="${X(lp[0])}" cy="${Y(lp[1])}" r="4"/>` : ''}`;
  }).join('');
  const labels = ends.map((e) => `<text class="end" x="${W - padR + 6}" y="${e.y}" dominant-baseline="central"><tspan class="sw s${e.s.slot}">■</tspan> ${e.s.name} ${yFmt(e.s.points[e.s.points.length - 1][1])}</text>`).join('');
  const legend = series.length > 1 ? `<div class="legend-row">${series.map((s) => `<span><i class="sw s${s.slot}"></i>${s.name}</span>`).join('')}</div>` : '';
  const data = encodeURIComponent(JSON.stringify({ series: series.map((s) => ({ name: s.name, points: s.points })), x0, x1, padL, padR, W }));
  return `<figure class="pg-fig">${label ? `<figcaption class="muted small">${label}</figcaption>` : ''}${legend}
    <div class="pg-chart" id="${id}" data-chart="${data}"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label || 'Chart'}">${grid}${xticks}${lines}${labels}<line class="cross" x1="0" x2="0" y1="${padT}" y2="${H - padB}" hidden/></svg><div class="tip" hidden></div></div></figure>`;
}

export function bindCharts(root, { xFmt = String, yFmt = (y) => String(Math.round(y)) } = {}) {
  for (const el of root.querySelectorAll('.pg-chart')) {
    const d = JSON.parse(decodeURIComponent(el.dataset.chart));
    const tip = el.querySelector('.tip');
    const cross = el.querySelector('.cross');
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      const sx = ((e.clientX - r.left) / r.width) * d.W;
      const x = d.x0 + ((sx - d.padL) / (d.W - d.padL - d.padR)) * (d.x1 - d.x0);
      if (sx < d.padL - 4 || sx > d.W - d.padR + 4) { tip.hidden = true; cross.setAttribute('hidden', ''); return; }
      const vals = d.series.map((s) => {
        let last = null;
        for (const p of s.points) { if (p[0] <= x + 1e-9) last = p; else break; }
        return last ? `${s.name} ${yFmt(last[1])}` : null;
      }).filter(Boolean);
      cross.removeAttribute('hidden');
      cross.setAttribute('x1', sx); cross.setAttribute('x2', sx);
      tip.innerHTML = `<b>${xFmt(x)}</b>${vals.length ? ' · ' + vals.join(' · ') : ''}`;
      tip.hidden = false;
      const px = (sx / d.W) * r.width;
      tip.style.left = `${Math.max(0, Math.min(r.width - tip.offsetWidth, px - tip.offsetWidth / 2))}px`;
    });
    el.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('hidden', ''); });
  }
}

const dateFmt = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const monthFmt = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });

export function createProgress(ctx) {
  const { $, esc } = ctx;
  const P = { ctl: null, data: null, user: null };

  async function load() {
    const user = $('progUser').value.trim();
    const note = $('progNote');
    if (!user) { note.className = 'field-note warn'; note.textContent = 'Type your chess.com username.'; return; }
    P.ctl?.abort();
    const ctl = new AbortController();
    P.ctl = ctl;
    ctx.rememberName(user);
    $('progGo').disabled = true;
    note.className = 'field-note';
    note.textContent = 'Getting your games…';
    try {
      const saved = $('progMonths').value === 'all';
      const games = saved ? await ctx.savedGames(user) : await chesscomHistory(user, { months: +$('progMonths').value, signal: ctl.signal, onStatus: (m) => { if (P.ctl === ctl) note.textContent = m; } });
      if (P.ctl !== ctl) return;
      if (saved && !games.length) {
        P.data = null;
        note.className = 'field-note warn';
        note.innerHTML = `No saved games for ${esc(user)} yet. Save them in <button class="linkish" data-pg-games>My games</button> first.`;
        render();
        return;
      }
      P.data = summarize(games, user);
      P.user = user;
      P.theory = null;
      note.textContent = P.data.rows.length ? `${P.data.rows.length.toLocaleString()} ${saved ? 'saved games' : 'games'}.` : `No standard chess games for ${user} in that time.`;
      render();
      const data = P.data;
      theory(data.rows, ctx.parseMoves).then((t) => { if (P.data === data) { P.theory = t; render(); } }).catch(() => {});
    } catch (err) {
      if (err?.name === 'AbortError' || P.ctl !== ctl) return;
      note.className = 'field-note bad';
      note.textContent = err.message;
    } finally {
      if (P.ctl === ctl) { P.ctl = null; $('progGo').disabled = false; }
    }
  }

  function gamesHtml() {
    const d = P.data;
    if (!d || !d.rows.length) return '';
    const classes = Object.keys(d.byClass);
    const charted = classes.filter((c) => c !== 'other' && d.byClass[c].points.length >= 3);
    const series = charted.map((c) => ({ name: cap(c), slot: CLASSES.indexOf(c) + 1, points: d.byClass[c].points }));
    const chart = series.length ? lineChart('pgRating', series, { label: 'chess.com rating after each game', xFmt: monthFmt }) : '';
    const table = `<table class="rv-table pg-table"><thead><tr><th></th><th>Games</th><th>Won · drawn · lost</th><th>Rating</th></tr></thead><tbody>
      ${classes.map((c) => {
        const s = d.byClass[c];
        const n = (x) => String(Math.round(+x));
        const ch = s.last != null && s.first != null ? s.last - s.first : null;
        const rating = s.last == null ? '<span class="muted">–</span>' : `${n(s.last)}${ch != null && s.games > 1 ? ` <span class="${ch >= 0 ? 'up' : 'down'}">${ch >= 0 ? '+' : '−'}${n(Math.abs(ch))}</span>` : ''} <span class="muted">peak ${n(s.peak)}</span>`;
        return `<tr><th scope="row">${c === 'other' ? 'Other' : cap(c)}</th><td>${s.games}</td><td>${s.w} · ${s.d} · ${s.l} <span class="muted">(${pct((s.w + s.d / 2) / s.games)})</span></td><td>${rating}</td></tr>`;
      }).join('')}</tbody></table>`;
    const op = d.openings.filter((o) => o.w.n + o.b.n >= 2).slice(0, 10);
    const cell = (x) => (x.n ? `${x.n} <span class="muted">· ${pct(x.s / x.n)}</span>` : '<span class="muted">–</span>');
    const openings = op.length ? `<div><h3 class="rv-h">Openings <span class="muted small">(games · score)</span></h3>
      <table class="rv-table pg-table"><thead><tr><th>Opening</th><th>As White</th><th>As Black</th></tr></thead><tbody>
      ${op.map((o) => `<tr><th scope="row">${esc(o.name)}</th><td>${cell(o.w)}</td><td>${cell(o.b)}</td></tr>`).join('')}</tbody></table></div>` : '';
    const best = d.openings.filter((o) => o.w.n + o.b.n >= 5).map((o) => ({ o, s: (o.w.s + o.b.s) / (o.w.n + o.b.n) })).sort((a, b) => b.s - a.s);
    const tips = [];
    if (best.length >= 2) tips.push(`Best opening: <b>${esc(best[0].o.name)}</b> (${pct(best[0].s)}). Weakest: <b>${esc(best[best.length - 1].o.name)}</b> (${pct(best[best.length - 1].s)}).`);
    if (d.losses) tips.push(`${d.timeLosses} of your ${d.losses} losses ${d.timeLosses === 1 ? 'was' : 'were'} on time${d.timeWins ? `; ${d.timeWins} win${d.timeWins === 1 ? '' : 's'} came when the opponent ran out of time` : ''}.`);
    if (d.acc) tips.push(`chess.com reviewed ${d.acc.n} of these games: average accuracy ${d.acc.mean.toFixed(1)}.`);
    const rh = rhythm(d.rows);
    const cellR = (e) => (e ? `${e.n} <span class="muted">· ${pct(e.s / e.n)}</span>` : '<span class="muted">–</span>');
    const timeRows = ['Morning (6–12)', 'Afternoon (12–18)', 'Evening (18–24)', 'Night (0–6)'].filter((k) => rh.times.get(k)).map((k) => `<tr><th scope="row">${k}</th><td>${cellR(rh.times.get(k))}</td></tr>`).join('');
    const dayRows = [...rh.days.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, e]) => `<tr><th scope="row">${esc(k)}</th><td>${cellR(e)}</td></tr>`).join('');
    const a = rh.after;
    const tilt = a[2].n >= 5 && a[0].n ? `<p class="field-note">After two losses in a row you score <b>${pct(a[2].s / a[2].n)}</b> (${a[2].n} games), against ${pct(a[0].s / a[0].n)} after a win or a draw${a[2].s / a[2].n < a[0].s / a[0].n - 0.08 ? ': a good moment to stop for the day.' : '.'}</p>` : '';
    const when = `<div><h3 class="rv-h">When you play best <span class="muted small">(games · score)</span></h3>
      <div class="pg-two"><table class="rv-table pg-table"><tbody>${timeRows}</tbody></table><table class="rv-table pg-table"><tbody>${dayRows}</tbody></table></div>${tilt}</div>`;
    const th = P.theory;
    const theoryHtml = th ? `<div><h3 class="rv-h">Opening theory</h3>
      <p class="field-note">Your games follow the masters' book for ${th.avg.toFixed(1)} moves (plies) on average.</p>
      ${th.leaves.length ? `<p class="field-note">Where you most often leave it yourself:</p><ul class="pg-notes">${th.leaves.slice(0, 4).map((e) => `<li>${esc(lineText(e.line.slice(0, -1)))} … <b>${esc(e.move)}</b> <span class="muted">(${e.n} game${e.n === 1 ? '' : 's'}, ${pct(e.s / e.n)})</span></li>`).join('')}</ul>` : ''}</div>` : '<p class="field-note">Working out how long your games follow theory…</p>';
    return `<section class="pg-sec"><h3 class="rv-h">Your chess.com games</h3>${chart}${table}${tips.length ? `<ul class="pg-notes">${tips.map((t) => `<li>${t}</li>`).join('')}</ul>` : ''}${openings}${theoryHtml}${when}</section>`;
  }

  function lineText(sans) { return sans.map((x, i) => (i % 2 ? x : `${i / 2 + 1}. ${x}`)).join(' '); }

  function trainingHtml() {
    const st = puzzleState();
    const h = st.history;
    let puzzles = '<p class="field-note">No rated puzzles yet.</p>';
    if (h.length) {
      const pts = [[0, 1500], ...h.map((x, i) => [i + 1, x.after])];
      const solved = h.filter((x) => x.solved).length;
      const themes = new Map();
      for (const x of h) for (const t of x.themes || []) {
        if (['short', 'long', 'veryLong', 'oneMove', 'advantage', 'crushing', 'equality', 'middlegame', 'endgame', 'opening', 'master', 'masterVsMaster', 'superGM'].includes(t)) continue;
        const e = themes.get(t) || { n: 0, ok: 0 };
        e.n++; if (x.solved) e.ok++;
        themes.set(t, e);
      }
      const weak = [...themes.entries()].filter(([, e]) => e.n >= 4).map(([t, e]) => ({ t, rate: e.ok / e.n, n: e.n })).sort((a, b) => a.rate - b.rate).slice(0, 4);
      puzzles = lineChart('pgPuzzle', [{ name: 'Puzzles', slot: 1, points: pts }], { height: 150, label: 'Puzzle rating, puzzle by puzzle', xFmt: (x) => `#${Math.round(x)}` })
        + `<p class="field-note">${h.length} rated puzzles, ${pct(solved / h.length)} solved. Rating ${Math.round(st.rating.r)}.</p>`
        + (weak.length ? `<p class="field-note">Themes you miss most: ${weak.map((w) => `<button class="linkish" data-pg-theme="${esc(w.t)}">${esc(themeName(w.t))}</button> (${pct(w.rate)} of ${w.n})`).join(', ')}.</p>` : '');
    }
    const reviews = reviewHistory();
    let rev = '<p class="field-note">No games reviewed in this browser yet.</p>';
    if (reviews.length) {
      const mine = reviews.map((r) => (r.me ? r[r.me] : null)).filter(Boolean);
      const list = mine.length ? mine : reviews.flatMap((r) => [r.w, r.b]);
      const accs = list.map((s) => s.accuracy).filter((x) => x != null);
      const per = (ph) => {
        const xs = list.map((s) => s.phases?.[ph]).filter(Boolean);
        return xs.length ? { acc: xs.reduce((a, x) => a + x.acc, 0) / xs.length, err: xs.reduce((a, x) => a + x.errors, 0) / list.length } : null;
      };
      const rows = ['opening', 'middlegame', 'endgame'].map((ph) => [ph, per(ph)]).filter(([, v]) => v);
      const motifs = {};
      for (const sd of list) for (const [k, v] of Object.entries(sd.motifs || {})) motifs[k] = (motifs[k] || 0) + v;
      const mt = Object.entries(motifs).sort((x, y) => y[1] - x[1]);
      const motifHtml = mt.length ? `<p class="field-note">Your mistakes and blunders, by kind:</p><ul class="pg-notes">${mt.slice(0, 5).map(([k, v]) => `<li>${esc(MOTIF_NAMES[k] || k)}: <b>${v}</b>${MOTIF_THEME[k] ? ` · <button class="linkish" data-pg-theme="${MOTIF_THEME[k]}">practise</button>` : ''}</li>`).join('')}</ul>` : '';
      rev = motifHtml + `<p class="field-note">${reviews.length} game${reviews.length === 1 ? '' : 's'} reviewed${mine.length ? ` (${mine.length} with your side known)` : ''}: average accuracy ${accs.length ? (accs.reduce((a, b) => a + b, 0) / accs.length).toFixed(1) : '–'}, ${(list.reduce((a, s) => a + s.blunders, 0) / list.length).toFixed(1)} blunders and ${(list.reduce((a, s) => a + s.mistakes + (s.misses || 0), 0) / list.length).toFixed(1)} mistakes or misses a game.</p>`
        + (rows.length ? `<table class="rv-table pg-table"><thead><tr><th>Phase</th><th>Move accuracy</th><th>Errors a game</th></tr></thead><tbody>${rows.map(([ph, v]) => `<tr><th scope="row">${cap(ph)}</th><td>${v.acc.toFixed(0)}%</td><td>${v.err.toFixed(2)}</td></tr>`).join('')}</tbody></table>` : '');
    }
    const cards = st.cards.length;
    const ls = lichessSession();
    let lichess = ls
      ? `<p class="field-note">Signed in to lichess${ls.user ? ` as <b>${esc(ls.user)}</b>` : ''}. <button class="linkish" data-lichess="out">Sign out</button></p>`
      : '<p class="field-note"><button class="linkish" data-lichess="in">Sign in with lichess</button> to see your lichess puzzle themes here, use lichess\'s rated games in How did we get here?, and see what players at your rating play in the opening trainer.</p>';
    const db = P.dashboard;
    if (ls && db?.themes) {
      const th = Object.entries(db.themes).map(([k, v]) => ({ k, name: v.theme || themeName(k), nb: v.results?.nb || 0, wins: v.results?.firstWins || 0 })).filter((x) => x.nb >= 5)
        .sort((a, b) => a.wins / a.nb - b.wins / b.nb).slice(0, 5);
      if (th.length) lichess += `<p class="field-note">Your weakest lichess puzzle themes (last ${db.days || 30} days):</p><ul class="pg-notes">${th.map((x) => `<li>${esc(x.name)}: ${pct(x.wins / x.nb)} of ${x.nb} at the first try · <button class="linkish" data-pg-theme="${esc(x.k)}">practise</button></li>`).join('')}</ul>`;
    }
    return `<section class="pg-sec"><h3 class="rv-h">lichess</h3>${lichess}</section><section class="pg-sec"><h3 class="rv-h">Training in this browser</h3>${puzzles}
      <h3 class="rv-h">Reviewed games</h3>${rev}
      ${cards ? `<p class="field-note">${cards} position${cards === 1 ? '' : 's'} from your mistakes saved for practice.</p>` : ''}</section>`;
  }

  function render() {
    const out = $('progOut');
    out.innerHTML = gamesHtml() + trainingHtml();
    bindCharts(out, { xFmt: (x) => (x > 1e11 ? dateFmt(x) : `Puzzle ${Math.round(x)}`) });
  }

  function onShow() {
    if (!$('progUser').value) $('progUser').value = ctx.myNames()[0] || '';
    render();
    if (lichessSession() && !P.dashboard) puzzleDashboard(30).then((d) => { P.dashboard = d; render(); }).catch(() => {});
  }

  function bind() {
    $('progGo').addEventListener('click', load);
    $('progUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') load(); });
    $('progOut').addEventListener('click', (e) => {
      const b = e.target.closest('[data-pg-theme]');
      if (b) ctx.practiseTheme(b.dataset.pgTheme);
    });
    $('progNote').addEventListener('click', (e) => { if (e.target.closest('[data-pg-games]')) ctx.setTab('games'); });
  }

  return { bind, onShow };
}
