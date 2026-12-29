import { Engine, formatEval, onEngineDownload } from './engine.js';
import { winPercent, moveAccuracy, negateScore, toWhite, judgement, gameAccuracy } from './accuracy.js';
import { compareMove, chances } from './judge.js';
import { explainSlip } from './motifs.js';
import { threatOf } from './threats.js';
import { collectFromReview } from './convert.js';
import { logActivity } from './plan.js';
import { loadOpeningNames, openingTrail, openingText } from './opening-names.js';
import { mateName } from './mates.js';

export const DEPTHS = {
  quick: { label: 'Quick', nodes: 150000 },
  standard: { label: 'Standard', nodes: 400000 },
  deep: { label: 'Deep', nodes: 1200000 },
};
const HISTORY_KEY = 'retrograde.reviews.v1';
const GLYPH = { blunder: '??', mistake: '?', inaccuracy: '?!', great: '!', best: '★', book: '≡' };
const KIND_NAME = { blunder: 'Blunder', mistake: 'Mistake', inaccuracy: 'Inaccuracy', great: 'Only move', best: 'Best move', book: 'Book move' };
const fenKey = (f) => f.split(' ').slice(0, 4).join(' ');
const sideOf = (fen) => (fen.split(' ')[1] === 'b' ? 'b' : 'w');
const colorName = (c) => (c === 'b' ? 'Black' : 'White');
const pct = (x) => `${Math.round(x)}%`;
const clockText = (s) => {
  if (s == null || !Number.isFinite(s)) return '';
  s = Math.max(0, s);
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.floor(s)} s`;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(Math.floor(s % 60)).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

export function pgnClocks(pgn, plies) {
  if (!pgn) return null;
  const body = pgn.replace(/^\[[^\]\n]*\]\s*$/gm, '');
  const clk = [...body.matchAll(/\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/g)].map((m) => +m[1] * 3600 + +m[2] * 60 + +m[3]);
  if (clk.length < plies || !plies) return null;
  return clk.slice(0, plies);
}

export function timeControl(h) {
  const m = /^(\d+)(?:\+(\d+))?$/.exec(String(h || '').trim());
  return m ? { base: +m[1], inc: +(m[2] || 0) } : null;
}

export function openingName(h) {
  if (!h) return null;
  if (h.Opening && h.Opening !== '?') return h.Opening;
  const u = /\/openings\/([^?#]+)/.exec(h.ECOUrl || '');
  if (!u) return null;
  const words = decodeURIComponent(u[1]).split('-');
  const cut = words.findIndex((w) => /^\d/.test(w));
  const name = (cut > 0 ? words.slice(0, cut) : words).join(' ').replace(/\.\.\.$/, '').trim()
    .replace(/\b(Queen|King|Bishop|Knight|Rook)s\b(?= (Pawn|Gambit|Indian|Opening|Attack|Defense|Fianchetto))/g, "$1's")
    .replace(/\bVan t\b/, "Van 't");
  return name || null;
}

function material(fen) {
  const rows = fen.split(' ')[0].split('/');
  const count = (rows.join('').match(/[nbrqNBRQ]/g) || []).length;
  const backW = (rows[7].match(/[NBRQK]/g) || []).length;
  const backB = (rows[0].match(/[nbrqk]/g) || []).length;
  return { mm: count, sparse: backW < 4 || backB < 4 };
}

export function reviewHistory() {
  try { const h = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); return Array.isArray(h) ? h : []; } catch { return []; }
}
function keepReview(entry) {
  try {
    const h = reviewHistory().filter((e) => e.id !== entry.id);
    h.push(entry);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-300)));
  } catch {}
}

export function analyse(game, evals, { book = null, replay = null, legalCount = null } = {}) {
  const positions = [game.start, ...game.moves.map((m) => m.fen)];
  const n = game.moves.length;
  const top = (i) => evals[i].lines[0] || {};
  const sc = (l) => (l.mate != null ? { mate: l.mate } : { cp: l.cp ?? 0 });
  const whiteScore = positions.map((f, i) => toWhite(sc(top(i)), sideOf(f)));
  const whiteWin = whiteScore.map(winPercent);
  const clocks = pgnClocks(game.pgn, n);
  const tc = timeControl(game.headers?.TimeControl);
  let mid = null, end = null;
  positions.forEach((f, i) => {
    const m = material(f);
    if (mid == null && (m.mm <= 10 || m.sparse)) mid = i;
    if (end == null && m.mm <= 6) end = i;
  });
  const per = [];
  let inBook = !!book, bookPly = 0;
  for (let i = 0; i < n; i++) {
    const fen = positions[i], mover = sideOf(fen), mv = game.moves[i];
    const before = sc(top(i)), after = negateScore(sc(top(i + 1)));
    const wb = winPercent(before), wa = winPercent(after);
    const acc = moveAccuracy(wb, wa);
    const tag = judgement(before, after);
    const bestU = top(i).pv?.[0] || evals[i].best || null;
    const second = evals[i].lines[1] || null;
    const bk = inBook && i < (book?.plies || 0) ? book.moves(fen).find((x) => x.u === mv.u && x.n >= 2) : null;
    if (bk) bookPly = i + 1; else inBook = false;
    const prev = game.moves[i - 1];
    const recapture = prev && /x/.test(prev.s) && prev.u.slice(2, 4) === mv.u.slice(2, 4);
    const only = !tag && bestU === mv.u && second && before.mate == null && wb > 12 && wb < 88 && !recapture
      && !/\+$/.test(prev?.s || '') && (legalCount ? legalCount(fen) > 1 : true)
      && chances(before) - chances(sc(second)) >= 0.3;
    let kind = tag;
    if (!kind) kind = bk ? 'book' : only ? 'great' : bestU === mv.u ? 'best' : null;
    const bestLine = bestU && bestU !== mv.u && replay ? replay(fen, (top(i).pv || [bestU]).slice(0, 10)) : null;
    let spent = null, left = null;
    if (clocks) {
      left = clocks[i];
      const prevLeft = i >= 2 ? clocks[i - 2] : tc ? tc.base : null;
      if (prevLeft != null) spent = Math.max(0, prevLeft - left + (tc ? tc.inc : 0));
    }
    per.push({
      i, ply: i + 1, mover, u: mv.u, san: mv.s, before, after, wb, wa, acc, tag, kind, phase: 'opening', book: !!bk,
      best: bestU, bestSan: bestLine?.[0]?.s || (bestU === mv.u ? mv.s : null), bestLine,
      second: second ? { u: second.pv?.[0], score: sc(second) } : null,
      cpLoss: Math.max(0, cpOf(before) - cpOf(after)), spent, left,
    });
  }
  if (replay) {
    for (const p of per) {
      if (!p.tag) continue;
      p.reply = evals[p.i + 1].lines[0]?.pv || [];
      p.bestPv = top(p.i).pv || [];
      p.why = explainSlip({ fen: positions[p.i], move: p.u, san: p.san, mover: p.mover, before: p.before, after: p.after, best: p.bestPv, reply: p.reply, replay });
    }
  }
  const midStart = Math.min(mid ?? Infinity, Math.max(bookPly, 20));
  for (const p of per) p.phase = end != null && p.i >= end ? 'endgame' : p.i < midStart ? 'opening' : 'middlegame';
  const ga = gameAccuracy(whiteWin, sideOf(positions[0]));
  const sides = {};
  for (const c of ['w', 'b']) {
    const mine = per.filter((p) => p.mover === c);
    const phases = {};
    for (const ph of ['opening', 'middlegame', 'endgame']) {
      const list = mine.filter((p) => p.phase === ph);
      phases[ph] = list.length ? {
        moves: list.length, acc: list.reduce((a, p) => a + p.acc, 0) / list.length,
        errors: list.filter((p) => p.tag === 'mistake' || p.tag === 'blunder').length,
      } : null;
    }
    const motifs = {};
    for (const p of mine) if (p.why && (p.tag === 'mistake' || p.tag === 'blunder')) motifs[p.why.motif] = (motifs[p.why.motif] || 0) + 1;
    sides[c] = {
      accuracy: c === 'w' ? ga.w : ga.b, moves: mine.length, motifs,
      blunders: mine.filter((p) => p.tag === 'blunder').length,
      mistakes: mine.filter((p) => p.tag === 'mistake').length,
      inaccuracies: mine.filter((p) => p.tag === 'inaccuracy').length,
      great: mine.filter((p) => p.kind === 'great').length,
      acpl: mine.length ? Math.round(mine.reduce((a, p) => a + Math.min(1000, p.cpLoss), 0) / mine.length) : null,
      phases,
      time: clocks ? { spent: mine.reduce((a, p) => a + (p.spent || 0), 0), lowest: Math.min(...mine.map((p) => p.left ?? Infinity)) } : null,
    };
  }
  const moments = per.map((p) => ({ i: p.i, swing: whiteWin[p.i + 1] - whiteWin[p.i] }))
    .filter((m) => Math.abs(m.swing) >= 12 && per[m.i].tag)
    .sort((a, b) => Math.abs(b.swing) - Math.abs(a.swing)).slice(0, 5).sort((a, b) => a.i - b.i);
  return { positions, per, sides, whiteScore, whiteWin, bookPly, moments, clocks: !!clocks, tc, phaseStart: { mid: Number.isFinite(midStart) ? midStart : null, end } };
}

function cpOf(s) {
  if (s.mate != null) return s.mate > 0 ? 1000 : -1000;
  return Math.max(-1000, Math.min(1000, s.cp ?? 0));
}

export function createReview(ctx) {
  const { $, esc, board, info } = ctx;
  const R = { src: 'loaded', depth: ctx.store.get('reviewDepth', 'standard'), run: null, result: null, ply: 0, retry: null, cache: new Map(),
    showThreat: !!ctx.store.get('reviewThreats', false), threats: new Map(), download: null };
  if (!DEPTHS[R.depth]) R.depth = 'standard';
  onEngineDownload((p) => {
    R.download = p.failed || p.done ? null : p;
    if (!R.run || R.run.status !== 'running' || R.result) return;
    if (!R.download && R.run.done === 0) R.run.t0 = performance.now();
    renderOut();
  });

  function sourceGame() {
    if (R.src === 'play') {
      const g = ctx.playGame();
      if (!g || !g.moves.length) return null;
      return { start: g.start, moves: g.moves.slice(), meta: null, headers: {}, pgn: null, origin: 'play' };
    }
    const L = ctx.loadedGame();
    if (!L || !L.moves.length) return null;
    return { start: L.start_fen, moves: L.moves.slice(), meta: L.meta || null, headers: L.headers || {}, pgn: L.pgn || null, origin: 'loaded', pick: L.pick };
  }

  function players(g) {
    const h = g.headers || {}, m = g.meta || {};
    const nm = (x) => (x && x !== '?' ? x : null);
    return {
      w: { name: nm(m.white) || nm(h.White) || 'White', elo: m.whiteElo || (h.WhiteElo && +h.WhiteElo) || null },
      b: { name: nm(m.black) || nm(h.Black) || 'Black', elo: m.blackElo || (h.BlackElo && +h.BlackElo) || null },
    };
  }

  function mySide(g) {
    const me = ctx.myNames().map((x) => x.toLowerCase());
    const p = players(g);
    if (me.includes(p.w.name.toLowerCase())) return 'w';
    if (me.includes(p.b.name.toLowerCase())) return 'b';
    return null;
  }

  function describeSource() {
    const both = { loaded: ctx.loadedGame()?.moves?.length || 0, play: ctx.playGame()?.moves?.length || 0 };
    for (const b of ctx.$$('#reviewSrc button')) b.disabled = !both[b.dataset.src];
    if (!both[R.src] && both[R.src === 'loaded' ? 'play' : 'loaded']) R.src = R.src === 'loaded' ? 'play' : 'loaded';
    ctx.setSeg('reviewSrc', 'src', R.src);
    const g = sourceGame();
    const el = $('reviewWhat');
    if (!g) {
      el.className = 'field-note warn';
      el.innerHTML = 'No game to review yet. Import one from chess.com or lichess (or paste a PGN) in <button class="linkish" data-goto-setup-moves>Set up</button>, or play one in Play.';
      $('reviewRun').disabled = true;
      return;
    }
    $('reviewRun').disabled = false;
    const p = players(g);
    const elo = (x) => (x.elo ? ` (${x.elo})` : '');
    el.className = 'field-note';
    el.textContent = `${p.w.name}${elo(p.w)} – ${p.b.name}${elo(p.b)} · ${g.moves.length} moves (plies)${openingName(g.headers) ? ' · ' + openingName(g.headers) : ''}`;
  }

  async function evalPosition(engine, fen, nodes) {
    const key = fenKey(fen) + '|' + nodes;
    if (R.cache.has(key)) return R.cache.get(key);
    const inf = info(fen);
    let out;
    if (inf.outcome?.kind === 'checkmate') out = { lines: [{ mate: -1, pv: [] }] };
    else if (inf.outcome) out = { lines: [{ cp: 0, pv: [] }] };
    else {
      const r = await engine.go(fen, { nodes, multipv: Math.min(2, inf.legal.length), keep: true, relative: true });
      if (r.stopped) throw new Error('cancelled');
      const lines = r.lines.filter((l) => l.cp != null || l.mate != null).map((l) => ({ cp: l.cp, mate: l.mate, pv: l.pv || [] }));
      if (!lines.length) throw new Error('Stockfish returned no score');
      out = { lines, best: r.best };
    }
    if (R.cache.size > 6000) R.cache.delete(R.cache.keys().next().value);
    R.cache.set(key, out);
    return out;
  }

  async function run() {
    const g = sourceGame();
    if (!g) return;
    stop();
    const nodes = DEPTHS[R.depth].nodes;
    const es = ctx.engineSettings();
    const k = Math.max(1, Math.min(6, es.searchEngines || ctx.autoEngines()));
    const engines = Array.from({ length: k }, (_, i) => new Engine('review' + i, () => ({ net: ctx.engineSettings().searchNet, threads: 1, hash: 32 })));
    const positions = [g.start, ...g.moves.map((m) => m.fen)];
    const runState = { g, nodes, engines, evals: new Array(positions.length), done: 0, total: positions.length, status: 'running', t0: performance.now() };
    R.run = runState;
    R.result = null;
    R.retry = null;
    R.ply = g.origin === 'loaded' ? g.pick ?? g.moves.length : g.moves.length;
    $('reviewRun').hidden = true;
    $('reviewStop').hidden = false;
    renderOut();
    const [book, names] = await Promise.all([ctx.loadBook(), loadOpeningNames()]);
    let next = 0;
    const tick = throttle(() => { if (R.run === runState && runState.status === 'running') renderOut(); }, 250);
    const live = () => R.run === runState && runState.status === 'running';
    await Promise.allSettled(engines.map(async (e) => {
      try {
        while (next < positions.length && live()) {
          const i = next++;
          runState.evals[i] = await evalPosition(e, positions[i], nodes);
          runState.done++;
          tick();
        }
      } catch (err) {
        if (live() && err?.message !== 'cancelled') { runState.status = 'error'; runState.error = err?.message || String(err); }
      }
    }));
    for (const e of engines) e.terminate();
    if (R.run !== runState) return;
    $('reviewRun').hidden = false;
    $('reviewStop').hidden = true;
    if (runState.done < positions.length) {
      if (runState.status === 'running') runState.status = 'stopped';
      renderOut();
      return;
    }
    runState.status = 'done';
    R.result = analyse(g, runState.evals, { book, replay: ctx.replay, legalCount: (f) => info(f).legal.length });
    R.result.openings = openingTrail(names, R.result.positions);
    const last = R.result.positions[R.result.positions.length - 1];
    R.result.mate = info(last).outcome?.kind === 'checkmate' ? mateName(last) : null;
    R.result.players = players(g);
    R.result.me = mySide(g);
    R.result.game = g;
    if (R.result.me) ctx.setOrientation(R.result.me === 'b' ? 'black' : 'white');
    remember(g, R.result);
    logActivity('reviews');
    const pl = R.result.players;
    R.result.collected = collectFromReview(R.result, { title: `${pl.w.name} – ${pl.b.name}`, url: g.meta?.url || null, result: g.headers?.Result || null });
    renderOut();
    ctx.render();
    enrichThreats(R.result);
  }

  async function enrichThreats(res) {
    for (const p of res.per) {
      if (R.result !== res) return;
      if (p.tag !== 'mistake' && p.tag !== 'blunder') continue;
      try {
        const t = await threatOf(res.positions[p.i], { info, replay: ctx.replay, base: p.before });
        if (R.result !== res) return;
        p.threatBefore = t;
        if (t?.significant && p.reply?.[0] === t.u) {
          p.why = explainSlip({ fen: res.positions[p.i], move: p.u, san: p.san, mover: p.mover, before: p.before, after: p.after, best: p.bestPv, reply: p.reply, threat: t.u, replay: ctx.replay });
          if (R.ply === p.ply && !R.retry) renderOut();
        }
      } catch {}
    }
    if (R.result === res) remember(res.game, res);
  }

  function stop() {
    if (R.run && R.run.status === 'running') {
      R.run.status = 'stopped';
      for (const e of R.run.engines) e.terminate();
    }
    $('reviewRun').hidden = false;
    $('reviewStop').hidden = true;
  }

  function remember(g, res) {
    const p = res.players;
    const id = g.meta?.url || `${g.start}|${g.moves.map((m) => m.u).join(' ')}`.slice(0, 400);
    const side = (c) => {
      const s = res.sides[c];
      return { accuracy: s.accuracy, blunders: s.blunders, mistakes: s.mistakes, inaccuracies: s.inaccuracies, acpl: s.acpl, phases: s.phases, motifs: s.motifs,
        threats: res.per.filter((p) => p.mover === c && p.why?.ignoresThreat).length };
    };
    keepReview({
      id, at: Date.now(), white: p.w.name, black: p.b.name, me: res.me, url: g.meta?.url || null,
      site: g.meta?.site || null, opening: res.openings?.[res.openings.length - 1]?.name || openingName(g.headers), plies: g.moves.length,
      result: g.headers?.Result || null, w: side('w'), b: side('b'),
    });
  }

  function renderOut() {
    const out = $('reviewOut');
    const run = R.run;
    if (!run) { out.innerHTML = ''; return; }
    if (!R.result) {
      const pctDone = Math.round((run.done / run.total) * 100);
      const secs = (performance.now() - run.t0) / 1000;
      const eta = run.done > 2 ? Math.round((secs / run.done) * (run.total - run.done)) : null;
      let html;
      if (run.status === 'error') html = `<p class="msg bad">The review stopped: ${esc(run.error)}</p>`;
      else if (run.status === 'stopped') html = `<p class="msg warn">Review stopped after ${run.done} of ${run.total} positions.</p>`;
      else if (R.download && run.done === 0) {
        const d = R.download, mb = (n) => Math.round((n || 0) / 1048576), pct = Math.round((d.percent || 0) * 100);
        html = `<div class="progress"><span>Downloading Stockfish's full network first: ${mb(d.loaded)} of ${mb(d.total)} MB (${pct}%). It's kept in this browser, so this only happens once; the review starts as soon as it's in.</span><div class="bar"><i style="width:${pct}%;animation:none"></i></div></div>`;
      } else html = `<div class="progress"><span>Stockfish is looking at position ${run.done} of ${run.total} (${pctDone}%)${eta != null ? ` · about ${eta} s left` : ''} · ${run.engines.length} engine${run.engines.length > 1 ? 's' : ''} in parallel</span><div class="bar"><i style="width:${pctDone}%;animation:none"></i></div></div>`;
      out.innerHTML = html;
      return;
    }
    const res = R.result;
    out.innerHTML = summaryHtml(res) + graphHtml(res) + currentHtml(res) + movesHtml(res) + momentsHtml(res) + phaseHtml(res) + (res.clocks ? clockHtml(res) : '') + practiceHtml(res);
    bindGraph(out.querySelector('.rv-graph'), res.per.length);
    bindGraph(out.querySelector('.rv-clock'), res.per.length);
    scrollMoveIntoView();
  }

  function summaryHtml(res) {
    const side = (c) => {
      const s = res.sides[c], p = res.players[c];
      const theirs = c === 'w' ? res.game.meta?.accuracy?.white : res.game.meta?.accuracy?.black;
      return `<div class="rv-side${res.me === c ? ' me' : ''}">
        <div class="rv-name"><span class="rv-dot ${c}"></span>${esc(p.name)}${p.elo ? ` <span class="muted">(${p.elo})</span>` : ''}${res.me === c ? ' <span class="tag yours">You</span>' : ''}</div>
        <div class="rv-acc">${s.accuracy == null ? '–' : s.accuracy.toFixed(1)}</div>
        <div class="muted small">accuracy${theirs != null ? ` · ${esc(res.game.meta.site)} said ${theirs.toFixed(1)}` : ''}</div>
        <ul class="rv-counts">
          <li><b class="k-inaccuracy">${s.inaccuracies}</b> inaccurac${s.inaccuracies === 1 ? 'y' : 'ies'}</li>
          <li><b class="k-mistake">${s.mistakes}</b> mistake${s.mistakes === 1 ? '' : 's'}</li>
          <li><b class="k-blunder">${s.blunders}</b> blunder${s.blunders === 1 ? '' : 's'}</li>
          ${s.great ? `<li><b class="k-great">${s.great}</b> only move${s.great === 1 ? '' : 's'} found</li>` : ''}
          <li class="muted">Average centipawn loss ${s.acpl ?? '–'}</li>
        </ul></div>`;
    };
    const named = res.openings?.[res.openings.length - 1];
    const opening = named
      ? `<b>${esc(openingText(named))}</b>${named.at < res.per.length ? ` <span class="muted">(named through ${esc(moveLabel(res, named.at - 1))})</span>` : ''}. `
      : openingName(res.game.headers) ? `${esc(openingName(res.game.headers))}. ` : '';
    const book = res.bookPly ? `Both sides followed the masters' book for ${res.bookPly} move${res.bookPly === 1 ? '' : 's'} (plies), until ${moveLabel(res, res.bookPly - 1)}.` : '';
    const end = res.mate ? `<p class="field-note rv-mate">${colorName(res.per[res.per.length - 1].mover)} won with ${esc(res.mate.phrase)} (${esc(moveLabel(res, res.per.length - 1))}). ${esc(res.mate.about)}</p>` : '';
    return `<div class="rv-sum">${side('w')}${side('b')}</div>
      ${opening || book ? `<p class="field-note">${opening}${esc(book)}</p>` : ''}${end}`;
  }

  function moveLabel(res, i) {
    const parts = res.positions[0].split(' ');
    const ply = i + (parts[1] === 'b' ? 1 : 0);
    const num = +(parts[5] || 1) + Math.floor(ply / 2);
    return `${num}${ply % 2 ? '…' : '.'} ${res.per[i].san}`;
  }

  function graphHtml(res) {
    const W = 440, H = 120, n = res.per.length;
    const x = (i) => (n ? (i / n) * W : 0);
    const y = (w) => H - (w / 100) * H;
    const pts = res.whiteWin.map((w, i) => `${x(i).toFixed(1)},${y(w).toFixed(1)}`);
    const area = `M0,${H} L${pts.join(' L')} L${x(n).toFixed(1)},${H} Z`;
    const marks = res.per.filter((p) => p.tag).map((p) => `<circle class="dot k-${p.tag}" cx="${x(p.i + 1).toFixed(1)}" cy="${y(res.whiteWin[p.i + 1]).toFixed(1)}" r="4"/>`).join('');
    const mids = [res.phaseStart.mid, res.phaseStart.end].filter((v) => v != null && v > 0 && v < n)
      .map((v) => `<line class="phase" x1="${x(v)}" x2="${x(v)}" y1="0" y2="${H}"/>`).join('');
    return `<figure class="rv-fig"><figcaption class="muted small">White's winning chances, move by move <span class="legend"><i class="k-inaccuracy"></i>inaccuracy <i class="k-mistake"></i>mistake <i class="k-blunder"></i>blunder</span></figcaption>
      <div class="rv-graph" role="img" aria-label="Evaluation graph. Use the move list below to step through the game.">
      <svg viewBox="0 0 ${W} ${H}"><rect class="bg" width="${W}" height="${H}" rx="6"/><path class="area" d="${area}"/>
      <line class="mid" x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}"/>${mids}<line class="cur" x1="${x(R.ply)}" x2="${x(R.ply)}" y1="0" y2="${H}"/>${marks}</svg>
      <div class="tip" hidden></div></div></figure>`;
  }

  function clockHtml(res) {
    const W = 440, H = 90, n = res.per.length, mid = H / 2;
    const max = Math.max(1, ...res.per.map((p) => p.spent || 0));
    const bw = Math.max(1, W / Math.max(n, 1) - 1.5);
    const bars = res.per.map((p) => {
      const h = Math.max(0.5, ((p.spent || 0) / max) * (mid - 4));
      const xx = (p.i / n) * W;
      return p.mover === 'w'
        ? `<rect class="tw${p.tag === 'blunder' || p.tag === 'mistake' ? ' err' : ''}" x="${xx.toFixed(1)}" y="${(mid - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1"/>`
        : `<rect class="tb${p.tag === 'blunder' || p.tag === 'mistake' ? ' err' : ''}" x="${xx.toFixed(1)}" y="${mid.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1"/>`;
    }).join('');
    const tc = res.tc ? ` · ${Math.round(res.tc.base / 60)} min${res.tc.inc ? ` + ${res.tc.inc} s` : ''}` : '';
    const low = (c) => res.sides[c].time && Number.isFinite(res.sides[c].time.lowest) ? clockText(res.sides[c].time.lowest) : '–';
    return `<figure class="rv-fig"><figcaption class="muted small">Time spent on each move${tc}: White above the line, Black below; slips outlined in red</figcaption>
      <div class="rv-clock" role="img" aria-label="Time per move chart">
      <svg viewBox="0 0 ${W} ${H}"><line class="mid" x1="0" x2="${W}" y1="${mid}" y2="${mid}"/>${bars}<line class="cur" x1="${(R.ply / n) * W}" x2="${(R.ply / n) * W}" y1="0" y2="${H}"/></svg>
      <div class="tip" hidden></div></div>
      <p class="field-note">Lowest clock: ${esc(res.players.w.name)} ${low('w')}, ${esc(res.players.b.name)} ${low('b')}.</p></figure>`;
  }

  function currentHtml(res) {
    if (R.retry) return retryHtml(res);
    if (R.ply === 0) return `<div class="rv-now"><p><strong>Start of the game.</strong> Step through with ← and →, or click a move or the graph.</p></div>`;
    const p = res.per[R.ply - 1];
    const o = res.openings?.[R.ply];
    const opening = o ? `<p class="rv-opening${o.exact ? '' : ' past'}">${esc(openingText(o))}${o.exact ? '' : ` <span class="muted">· out of the named lines since ${esc(moveLabel(res, o.at))}</span>`}</p>` : '';
    const mated = info(res.positions[R.ply]).outcome?.kind === 'checkmate';
    const mate = mated ? mateName(res.positions[R.ply]) : null;
    const ev = res.whiteScore[R.ply];
    const kind = p.kind;
    let text = '';
    const mover = colorName(p.mover);
    if (p.tag) {
      text = p.why?.text ? `${esc(p.why.text)} ` : '';
      text += `<span class="muted">${mover}'s winning chances ${pct(p.wb)} → ${pct(p.wa)}.`;
      if (p.bestSan) text += ` Best was <b>${esc(p.bestSan)}</b>${p.bestLine?.length > 1 ? `, with ${esc(lineText(res, p.i, p.bestLine))}` : ''}.`;
      text += '</span>';
    } else if (kind === 'great') {
      const sec = p.second?.u ? ctx.replay(res.positions[p.i], [p.second.u])[0]?.s : null;
      text = `The only good move here${sec ? `: the next best, ${esc(sec)}, would have dropped ${mover}'s chances to ${pct(winPercent(p.second.score))}` : ''}.`;
    } else if (kind === 'book') text = 'A move strong players play in this position.';
    else if (kind === 'best') text = 'Stockfish\'s choice too.';
    else if (p.bestSan) text = `A fine move. Stockfish slightly preferred <b>${esc(p.bestSan)}</b>.`;
    const clock = p.spent != null ? ` <span class="muted">· took ${clockText(p.spent)}${p.left != null ? `, ${clockText(p.left)} left` : ''}</span>` : '';
    const retry = p.tag ? `<button data-rv="retry">Find a better move</button>` : '';
    const threat = threatHtml(res);
    const mateLine = mate ? `<p class="rv-mate"><b>${esc(mate.name)}.</b> ${esc(mate.about)}${mate.theme ? ` <button class="linkish" data-rv-theme="${esc(mate.theme)}">Practise this pattern</button>` : ''}</p>` : '';
    return `<div class="rv-now k-${kind || 'none'}">
      ${opening}<p><strong>${esc(moveLabel(res, p.i))}${GLYPH[p.tag] || ''}</strong> ${kind ? `<span class="rv-kind k-${kind}">${KIND_NAME[kind]}</span>` : ''} <span class="rv-ev">${mated ? 'Checkmate' : esc(formatEval(ev))}</span>${clock}</p>
      ${mateLine}<p>${text}</p>${threat}
      <div class="row">${retry}<button data-rv="play">Play on from here</button></div></div>`;
  }

  function threatHtml(res) {
    const box = `<label class="rv-threat"><input type="checkbox" data-rv-threat${R.showThreat ? ' checked' : ''}> Show threats</label>`;
    if (!R.showThreat) return box;
    const fen = res.positions[R.ply];
    const t = R.threats.get(fen);
    if (t === undefined) {
      R.threats.set(fen, 'loading');
      threatOf(fen, { info, replay: ctx.replay }).then((x) => { R.threats.set(fen, x || null); if (R.result === res && res.positions[R.ply] === fen) { renderOut(); ctx.render(); } })
        .catch(() => R.threats.set(fen, null));
    }
    const line = t === 'loading' || t === undefined ? 'Looking for threats…' : t?.significant ? esc(t.text) : 'No real threat right now.';
    return `${box}<p class="rv-threat-line${t?.significant ? ' on' : ''}">${line}</p>`;
  }

  function retryHtml(res) {
    const t = R.retry;
    const p = res.per[t.i];
    const msg = t.msg ? `<p class="msg ${t.cls || ''}">${t.msg}</p>` : '';
    return `<div class="rv-now retry"><p><strong>Find a better move for ${colorName(p.mover)}</strong> than ${esc(moveLabel(res, p.i))}.</p>${msg}
      <div class="row">${t.solved ? '' : '<button data-rv="answer">Show the answer</button>'}<button data-rv="back">Back to the review</button></div></div>`;
  }

  function lineText(res, i, line) {
    const parts = res.positions[i].split(' ');
    let ply = parts[1] === 'b' ? 1 : 0;
    const base = +(parts[5] || 1);
    return line.slice(0, 6).map((m, k) => {
      const num = base + Math.floor(ply / 2);
      const s = ply % 2 === 0 ? `${num}. ${m.s}` : k === 0 ? `${num}… ${m.s}` : m.s;
      ply++;
      return s;
    }).join(' ');
  }

  function movesHtml(res) {
    const parts = res.positions[0].split(' ');
    let num = +(parts[5] || 1);
    let turn = parts[1] || 'w';
    let html = '';
    res.per.forEach((p, i) => {
      if (turn === 'w') html += `<span class="n">${num}.</span>`;
      else if (i === 0) html += `<span class="n">${num}.</span><span class="muted">…</span>`;
      html += `<button data-ply="${i + 1}" class="${i + 1 === R.ply ? 'cur ' : ''}${p.kind ? 'k-' + p.kind : ''}">${esc(p.san)}${GLYPH[p.tag] || (p.kind === 'great' ? '!' : '')}</button>`;
      if (turn === 'b') num++;
      turn = turn === 'w' ? 'b' : 'w';
    });
    return `<div class="movelist rv-moves" id="rvMoves">${html}</div>`;
  }

  function momentsHtml(res) {
    if (!res.moments.length) return '<p class="field-note">No big swings: neither side gave much away.</p>';
    const items = res.moments.map((m) => {
      const p = res.per[m.i];
      const who = colorName(p.mover);
      return `<button data-ply="${p.ply}"><span class="who">${esc(moveLabel(res, p.i))}${GLYPH[p.tag] || ''}</span><span class="sub">${p.why?.text ? esc(p.why.text) + ' ' : ''}${who}'s ${p.tag}: ${pct(p.wb)} → ${pct(p.wa)}${p.bestSan ? ` · best was ${esc(p.bestSan)}` : ''}</span></button>`;
    }).join('');
    return `<div><h3 class="rv-h">Where the game turned</h3><div class="import-list rv-moments">${items}</div></div>`;
  }

  function phaseHtml(res) {
    const row = (ph, name) => {
      const cell = (c) => {
        const s = res.sides[c].phases[ph];
        return s ? `<td>${s.acc.toFixed(0)}%${s.errors ? ` <span class="k-blunder">· ${s.errors} error${s.errors > 1 ? 's' : ''}</span>` : ''}</td>` : '<td class="muted">–</td>';
      };
      return `<tr><th scope="row">${name}</th>${cell('w')}${cell('b')}</tr>`;
    };
    return `<div><h3 class="rv-h">By phase <span class="muted small">(average move accuracy; errors are mistakes and blunders)</span></h3>
      <table class="rv-table"><thead><tr><th></th><th>${esc(res.players.w.name)}</th><th>${esc(res.players.b.name)}</th></tr></thead>
      <tbody>${row('opening', 'Opening')}${row('middlegame', 'Middlegame')}${row('endgame', 'Endgame')}</tbody></table></div>`;
  }

  function practiceHtml(res) {
    const side = R.practiceSide || res.me;
    const count = (c) => res.per.filter((p) => p.mover === c && (p.tag === 'mistake' || p.tag === 'blunder')).length;
    const pick = res.me ? '' : `<div class="seg" id="rvSide" aria-label="Your side">
      <button data-side="w" aria-selected="${side === 'w'}">I was White (${count('w')})</button>
      <button data-side="b" aria-selected="${side === 'b'}">I was Black (${count('b')})</button></div>`;
    const n = side ? count(side) : null;
    const kept = res.collected ? `<p class="field-note">${res.collected} position${res.collected === 1 ? '' : 's'} from this game ${res.collected === 1 ? 'was' : 'were'} added to Train → From your games (a win to convert, or a draw to hold).</p>` : '';
    return `<div class="rv-practice"><h3 class="rv-h">Learn from the mistakes</h3>${kept}
      <p class="field-note">Each mistake and blunder becomes a puzzle in Puzzles → My mistakes: find the move you missed. Puzzles you get right come back less often; ones you miss come back soon.</p>
      ${pick}<div class="row"><button class="primary" data-rv="practice"${side && n ? '' : ' disabled'}>${side ? (n ? `Add ${n} position${n === 1 ? '' : 's'} to My mistakes` : 'No mistakes to practise') : 'Pick your side first'}</button></div></div>`;
  }

  function scrollMoveIntoView() {
    const box = $('rvMoves');
    const cur = box?.querySelector('.cur');
    if (!cur) return;
    const b = box.getBoundingClientRect(), c = cur.getBoundingClientRect();
    if (c.top < b.top || c.bottom > b.bottom) box.scrollTop += c.top - b.top - (b.height - c.height) / 2;
  }

  function bindGraph(el, n) {
    if (!el) return;
    const tip = el.querySelector('.tip');
    const plyAt = (e) => {
      const r = el.getBoundingClientRect();
      return Math.max(0, Math.min(n, Math.round(((e.clientX - r.left) / r.width) * n)));
    };
    el.addEventListener('pointermove', (e) => {
      const res = R.result;
      if (!res) return;
      const k = plyAt(e);
      const p = k > 0 ? res.per[k - 1] : null;
      const r = el.getBoundingClientRect();
      let text = k === 0 ? 'Start' : `${moveLabel(res, k - 1)}${GLYPH[p.tag] || ''}`;
      if (el.classList.contains('rv-clock')) text += p?.spent != null ? ` · took ${clockText(p.spent)} · ${clockText(p.left)} left` : '';
      else text += ` · ${formatEval(res.whiteScore[k])} · White ${pct(res.whiteWin[k])}`;
      tip.textContent = text;
      tip.hidden = false;
      const xpx = (k / n) * r.width;
      tip.style.left = `${Math.max(0, Math.min(r.width - tip.offsetWidth, xpx - tip.offsetWidth / 2))}px`;
    });
    el.addEventListener('pointerleave', () => { tip.hidden = true; });
    el.addEventListener('click', (e) => go(plyAt(e)));
  }

  function renderBoard() {
    const res = R.result;
    board.setBadges([]);
    if (!res) {
      const g = sourceGame();
      const at = R.run ? R.ply : g?.origin === 'loaded' ? g.pick ?? g.moves.length : g?.moves.length || 0;
      const fen = g ? (at ? g.moves[at - 1]?.fen || g.start : g.start) : ctx.setupFen();
      board.mode = 'view';
      board.setLegal(null);
      board.setMarks({});
      board.setFen(fen, { check: info(fen).check });
      ctx.status(g ? 'The game to review' : 'No game loaded');
      return;
    }
    if (R.retry) return renderRetryBoard(res);
    const fen = res.positions[R.ply];
    const p = R.ply ? res.per[R.ply - 1] : null;
    board.mode = 'view';
    board.setLegal(null);
    board.setMarks({});
    board.setFen(fen, { lastMove: p ? [p.u.slice(0, 2), p.u.slice(2, 4)] : null, check: info(fen).check });
    const arrows = [];
    if (p && p.tag && p.best) arrows.push({ from: p.best.slice(0, 2), to: p.best.slice(2, 4), cls: 'a-hint' });
    const t = R.showThreat ? R.threats.get(fen) : null;
    if (t && t !== 'loading' && t.significant) arrows.push({ from: t.u.slice(0, 2), to: t.u.slice(2, 4), cls: 'a-threat' });
    board.setArrows(arrows);
    if (p && p.kind) board.setBadges([{ sq: p.u.slice(2, 4), text: GLYPH[p.kind], cls: 'b-' + p.kind }]);
    ctx.showNavs();
    const mate = info(fen).outcome?.kind === 'checkmate';
    ctx.status(p ? `${moveLabel(res, p.i)}${GLYPH[p.tag] || ''} · ${mate ? 'checkmate' : formatEval(res.whiteScore[R.ply])}` : 'Start of the game');
  }

  function renderRetryBoard(res) {
    const t = R.retry;
    const fen = t.fen || res.positions[t.i];
    const prev = t.i > 0 ? res.per[t.i - 1] : null;
    const inf = info(fen);
    board.mode = 'play';
    board.setMarks(t.marks || {});
    board.setFen(fen, { lastMove: t.last || (prev ? [prev.u.slice(0, 2), prev.u.slice(2, 4)] : null), check: inf.check });
    board.setArrows(t.arrows || []);
    board.setBadges(t.badges || []);
    board.setLegal(t.solved || t.checking || t.fen ? null : { color: sideOf(fen), dests: ctx.destsOf(inf), onMove: retryMove });
    ctx.status(t.solved ? 'Solved' : `Find a better move for ${colorName(sideOf(fen))}`);
  }

  async function retryMove(u) {
    const res = R.result, t = R.retry;
    if (!res || !t) return;
    const p = res.per[t.i];
    const fen = res.positions[t.i];
    const r = ctx.apply(fen, u);
    if (!r.ok) return;
    const sq = u.slice(2, 4);
    t.fen = r.fen;
    t.last = [u.slice(0, 2), sq];
    t.badges = [];
    t.checking = true;
    if (u === p.u) {
      t.msg = 'That\'s the move played in the game. Try another.';
      t.cls = 'warn';
      return undo(t, sq);
    }
    if (u === p.best) return solved(t, sq, `Yes: ${esc(r.san)} is Stockfish's choice.`);
    t.msg = 'Checking that move…';
    t.cls = 'muted';
    renderOut(); ctx.render();
    try {
      const c = await compareMove({ after: r.fen, overAfter: info(r.fen).outcome, best: p.before, nodes: Math.min(400000, DEPTHS[R.depth].nodes) });
      if (R.retry !== t) return;
      if (c.drop < 0.06) return solved(t, sq, `Good: ${esc(r.san)} is about as strong as the best move (${esc(p.bestSan)}).`);
      t.msg = `${esc(r.san)} isn't it: ${colorName(p.mover)}'s chances would be ${pct(winPercent(c.score))} against ${pct(p.wb)} with the best move. Try again.`;
      t.cls = 'bad';
    } catch {
      if (R.retry !== t) return;
      t.msg = 'Stockfish couldn\'t check that move. Try again.';
      t.cls = 'bad';
    }
    undo(t, sq);
  }

  function solved(t, sq, msg) {
    t.checking = false;
    t.solved = true;
    t.msg = msg;
    t.cls = 'good';
    t.badges = [{ sq, text: '✓', cls: 'b-right' }];
    renderOut(); ctx.render();
  }

  function undo(t, sq) {
    t.badges = [{ sq, text: '✗', cls: 'b-wrong' }];
    renderOut(); ctx.render();
    setTimeout(() => {
      if (R.retry !== t) return;
      t.fen = null; t.last = null; t.badges = []; t.checking = false;
      ctx.render();
    }, 700);
  }

  function go(ply) {
    if (!R.result) return;
    R.retry = null;
    R.ply = Math.max(0, Math.min(R.result.per.length, ply));
    renderOut();
    ctx.render();
  }

  function nav(where) {
    if (!R.result || R.retry) return false;
    const n = R.result.per.length;
    go({ first: 0, prev: R.ply - 1, next: R.ply + 1, last: n }[where]);
    return true;
  }

  function onClick(e) {
    const tick = e.target.closest('[data-rv-threat]');
    if (tick) { R.showThreat = tick.checked; ctx.store.set('reviewThreats', R.showThreat); renderOut(); ctx.render(); return; }
    const ply = e.target.closest('[data-ply]');
    if (ply && R.result) { go(+ply.dataset.ply); return; }
    const side = e.target.closest('#rvSide [data-side]');
    if (side) { R.practiceSide = side.dataset.side; renderOut(); return; }
    if (e.target.closest('[data-goto-setup-moves]')) { ctx.gotoSetupMoves(); return; }
    const theme = e.target.closest('[data-rv-theme]');
    if (theme) { ctx.practiseTheme(theme.dataset.rvTheme); return; }
    const b = e.target.closest('[data-rv]');
    if (!b || !R.result) return;
    const res = R.result;
    const act = b.dataset.rv;
    if (act === 'retry') {
      const p = res.per[R.ply - 1];
      R.retry = { i: p.i, msg: null };
      ctx.setOrientation(p.mover === 'w' ? 'white' : 'black');
      renderOut(); ctx.render();
    } else if (act === 'answer' && R.retry) {
      const p = res.per[R.retry.i];
      R.retry.solved = true;
      R.retry.msg = `The best move was <b>${esc(p.bestSan)}</b>${p.bestLine?.length > 1 ? `: ${esc(lineText(res, p.i, p.bestLine))}` : ''}.`;
      R.retry.cls = '';
      R.retry.arrows = p.best ? [{ from: p.best.slice(0, 2), to: p.best.slice(2, 4), cls: 'a-hint' }] : [];
      renderOut(); ctx.render();
    } else if (act === 'back') {
      const i = R.retry?.i;
      R.retry = null;
      if (i != null) R.ply = i + 1;
      renderOut(); ctx.render();
    } else if (act === 'play') {
      ctx.playFrom(res.game.start, res.game.moves.slice(0, R.ply));
    } else if (act === 'practice') {
      const side = R.practiceSide || res.me;
      if (!side) return;
      const p = res.players;
      const title = `${p.w.name} – ${p.b.name}`;
      const cards = res.per.filter((x) => x.mover === side && (x.tag === 'mistake' || x.tag === 'blunder') && x.best).map((x) => {
        const good = [x.best];
        if (x.second?.u && chances(x.before) - chances(x.second.score) < 0.05) good.push(x.second.u);
        return {
          fen: res.positions[x.i], playedUci: x.u, played: x.san, best: x.best, bestSan: x.bestSan, good,
          bestScore: x.before, loss: x.wb - x.wa, tag: x.tag, game: res.game.meta?.url || null, title,
          move: moveLabel(res, x.i), side, last: x.i > 0 ? res.per[x.i - 1].u : null,
        };
      });
      const added = ctx.addMistakes(cards);
      ctx.toast(added ? `Added ${added} position${added === 1 ? '' : 's'} to My mistakes` : 'Those positions are already in My mistakes');
      ctx.gotoMistakes();
    }
  }

  function currentEval() {
    if (!R.result || R.retry) return null;
    return R.result.whiteScore[R.ply] || null;
  }

  function onShow() { describeSource(); if (!R.run) $('reviewOut').innerHTML = ''; }

  function bind() {
    $('reviewSrc').addEventListener('click', (e) => {
      const b = e.target.closest('[data-src]');
      if (!b || b.disabled) return;
      R.src = b.dataset.src;
      describeSource();
      ctx.render();
    });
    $('reviewDepth').addEventListener('click', (e) => {
      const b = e.target.closest('[data-depth]');
      if (!b) return;
      R.depth = b.dataset.depth;
      ctx.store.set('reviewDepth', R.depth);
      ctx.setSeg('reviewDepth', 'depth', R.depth);
    });
    ctx.setSeg('reviewDepth', 'depth', R.depth);
    $('reviewRun').addEventListener('click', run);
    $('reviewStop').addEventListener('click', () => { stop(); renderOut(); });
    $('reviewOut').addEventListener('click', onClick);
    $('reviewWhat').addEventListener('click', onClick);
  }

  function reviewNow(src) {
    R.src = src;
    describeSource();
    run();
  }

  return { bind, onShow, renderBoard, nav, currentEval, reviewNow, stop, state: R };
}

function throttle(fn, ms) {
  let t = null;
  return () => {
    if (t) return;
    t = setTimeout(() => { t = null; fn(); }, ms);
  };
}
