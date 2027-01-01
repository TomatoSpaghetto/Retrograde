import { Engine, NetError, formatEval, onEngineDownload, whyFull } from './engine.js';
import { winPercent, moveAccuracy, negateScore, toWhite, gameAccuracy } from './accuracy.js';
import { compareMove, chances } from './judge.js';
import { explainSlip } from './motifs.js';
import { threatOf } from './threats.js';
import { collectFromReview } from './convert.js';
import { logActivity } from './plan.js';
import { loadOpeningNames, openingTrail, openingText } from './opening-names.js';
import { mateName } from './mates.js';
import { classifyMove, sacrifice, see, ERRORS, TABLE_ORDER, TUNING, CLASSES } from './classify.js';
import { mapOf, targetsOf, attackers, sideOf as stm, other as otherSide } from './chess-util.js';

function checked(fen) {
  const map = mapOf(fen), me = stm(fen), king = me === 'w' ? 'K' : 'k';
  for (const [sq, p] of map) if (p === king) return attackers(map, sq, otherSide(me)).length > 0;
  return false;
}
import { openingAt } from './opening-names.js';
import { classIcon, iconInner, CLASS_COLOR } from './class-icons.js';
import { describeMove, narrateLine, positionNotes, sanLine, scoreText, moveFacts, factPhrases, compareOptions } from './explain.js';
import { linesOf, lineOf } from './judge.js';

export const DEPTHS = {
  fast: { label: 'Fast', nodes: 50000 },
  quick: { label: 'Quick', nodes: 150000 },
  standard: { label: 'Standard', nodes: 400000 },
  deep: { label: 'Deep', nodes: 1200000 },
};
const HISTORY_KEY = 'retrograde.reviews.v1';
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

export function analyse(game, evals, { book = null, replay = null, legalCount = null, legalMoves = null, names = null, tuning = TUNING } = {}) {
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
    const bestU = top(i).pv?.[0] || evals[i].best || null;
    const second = evals[i].lines[1] || null;
    const bk = inBook && i < (book?.plies || 0) ? book.moves(fen).find((x) => x.u === mv.u && x.n >= 2) : null;
    if (bk) bookPly = i + 1; else inBook = false;
    const named = names && i < 40 ? openingAt(names, positions[i + 1]) : null;
    const prev = game.moves[i - 1];
    const recapture = !!prev && /x/.test(prev.s) && prev.u.slice(2, 4) === mv.u.slice(2, 4);
    const opp = evals[i + 1].lines;
    const sac = sacrifice(fen, mv.u, positions[i + 1], legalMoves ? legalMoves(positions[i + 1]) : null);
    const threat = /\+$/.test(mv.s) || targetsOf(mapOf(positions[i + 1]), mv.u.slice(2, 4)).length > 0;
    const loss = bestU === mv.u ? 0 : Math.max(0, (wb - wa) / 100);
    const freeGain = /x/.test(mv.s) ? see(mapOf(fen), mv.u.slice(2, 4), mover) : 0;
    const inCheck = prev ? /\+|#/.test(prev.s || '') : checked(fen);
    const inputs = {
      u: mv.u, best: bestU, mates: /#$/.test(mv.s || ''), epBefore: wb / 100, epAfter: wa / 100, epSecond: second ? winPercent(sc(second)) / 100 : null,
      legal: legalCount ? legalCount(fen) : 2, book: !!bk || !!named, recapture, prevLoss: i ? per[i - 1].loss : 0, sac,
      oppBest: opp[0] ? winPercent(sc(opp[0])) / 100 : null, oppSecond: opp[1] ? winPercent(sc(opp[1])) / 100 : null, threat, freeGain, inCheck,
      elo: +(game.headers?.[mover === 'w' ? 'WhiteElo' : 'BlackElo']) || 0,
    };
    const kind = classifyMove(inputs, tuning);
    inputs.oppBestU = opp[0]?.pv?.[0] || null;
    const tag = ERRORS.has(kind) ? kind : null;
    const bestLine = bestU && bestU !== mv.u && replay ? replay(fen, (top(i).pv || [bestU]).slice(0, 10)) : null;
    let spent = null, left = null;
    if (clocks) {
      left = clocks[i];
      const prevLeft = i >= 2 ? clocks[i - 2] : tc ? tc.base : null;
      if (prevLeft != null) spent = Math.max(0, prevLeft - left + (tc ? tc.inc : 0));
    }
    per.push({
      i, ply: i + 1, mover, u: mv.u, san: mv.s, before, after, wb, wa, acc, tag, kind, loss, sac, inputs, phase: 'opening', book: !!bk || !!named,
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
        errors: list.filter((p) => p.tag === 'mistake' || p.tag === 'blunder' || p.tag === 'miss').length,
      } : null;
    }
    const motifs = {};
    for (const p of mine) if (p.why && (p.tag === 'mistake' || p.tag === 'blunder' || p.tag === 'miss')) motifs[p.why.motif] = (motifs[p.why.motif] || 0) + 1;
    const counts = Object.fromEntries(TABLE_ORDER.map((k) => [k, mine.filter((p) => p.kind === k).length]));
    sides[c] = {
      accuracy: c === 'w' ? ga.w : ga.b, moves: mine.length, motifs,
      blunders: mine.filter((p) => p.tag === 'blunder').length,
      mistakes: mine.filter((p) => p.tag === 'mistake').length,
      inaccuracies: mine.filter((p) => p.tag === 'inaccuracy').length,
      misses: mine.filter((p) => p.tag === 'miss').length,
      great: mine.filter((p) => p.kind === 'great').length,
      brilliant: mine.filter((p) => p.kind === 'brilliant').length, counts,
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

const KEY_KINDS = new Set(['brilliant', 'great', 'tricky', 'inaccuracy', 'mistake', 'miss', 'blunder']);
const NAG = { brilliant: '!!', great: '!', tricky: '!?', inaccuracy: '?!', mistake: '?', miss: '?', blunder: '??' };
const VERB = {
  brilliant: 'is brilliant', great: 'is a great move', tricky: 'is tricky', best: 'is the best move', excellent: 'is excellent',
  good: 'is good', book: 'is a book move', forced: 'was forced', inaccuracy: 'is an inaccuracy', mistake: 'is a mistake',
  miss: 'is a miss', blunder: 'is a blunder',
};
const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const PHASES = [['opening', 'Opening'], ['middlegame', 'Middlegame'], ['endgame', 'Endgame']];
const sigOf = (g) => (g ? `${fenKey(g.start)}|${g.moves.map((m) => m.u).join(' ')}` : '');
const phaseKind = (acc) => (acc >= 95 ? 'best' : acc >= 85 ? 'excellent' : acc >= 70 ? 'good' : acc >= 55 ? 'inaccuracy' : acc >= 35 ? 'mistake' : 'blunder');
const andList2 = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const isError = (p) => !!p && (p.tag === 'mistake' || p.tag === 'blunder' || p.tag === 'miss');

export function createReview(ctx) {
  const { $, esc, board, info } = ctx;
  const saved = ctx.store.get('reviewOpts', {}) || {};
  const R = {
    src: 'loaded', pickedAt: 0, paste: null, depth: ctx.store.get('reviewDepth', 'standard'), run: null, result: null, ply: 0,
    retry: null, cache: new Map(), showThreat: !!ctx.store.get('reviewThreats', false), threats: new Map(), download: null,
    view: 'report', showBest: false, fixed: new Map(), settingsOpen: false, explore: null, lineReg: [], jobs: new Map(),
    deepOpen: !!ctx.store.get('reviewDeep', false), notesOpen: !!ctx.store.get('reviewNotes', false),
    opt: {
      arrows: saved.arrows !== false, badge: saved.badge !== false,
      keyFor: ['both', 'w', 'b'].includes(saved.keyFor) ? saved.keyFor : 'both', listIcons: saved.listIcons === 'key' ? 'key' : 'all',
    },
  };
  if (!DEPTHS[R.depth]) R.depth = 'standard';
  const saveOpts = () => ctx.store.set('reviewOpts', R.opt);
  onEngineDownload((p) => {
    if (p.memory) return;
    R.download = p.failed || p.done ? null : p;
    if (!R.run || R.run.status !== 'running') return;
    if (!R.download && R.run.done === 0) R.run.t0 = performance.now();
    if (R.result) { const bar = $('rvRerun'); if (bar) bar.outerHTML = rerunHtml(R.run); return; }
    renderOut();
  });

  function sourceGame(src = R.src) {
    if (src === 'play') {
      const g = ctx.playGame();
      if (!g || !g.moves.length) return null;
      return { start: g.start, moves: g.moves.slice(), meta: null, headers: {}, pgn: null, origin: 'play' };
    }
    if (src === 'paste') {
      const P = R.paste;
      if (!P || !P.moves.length) return null;
      return { start: P.start, moves: P.moves.slice(), meta: null, headers: P.headers || {}, pgn: P.text, origin: 'paste' };
    }
    const L = ctx.loadedGame();
    if (!L || !L.moves.length) return null;
    return { start: L.start_fen, moves: L.moves.slice(), meta: L.meta || null, headers: L.headers || {}, pgn: L.pgn || null, origin: 'loaded', pick: L.pick };
  }

  function available() {
    return { loaded: ctx.loadedGame()?.moves?.length || 0, play: ctx.playGame()?.moves?.length || 0, paste: R.paste?.moves?.length || 0 };
  }

  function newest() {
    const have = available();
    const at = { loaded: ctx.loadedAt(), play: ctx.playAt(), paste: R.paste?.at || 0 };
    let best = null;
    for (const k of ['loaded', 'play', 'paste']) if (have[k] && (best == null || at[k] > at[best])) best = k;
    return best ? { src: best, at: at[best] } : null;
  }

  function players(g) {
    const h = g.headers || {}, m = g.meta || {};
    const nm = (x) => (typeof x === 'string' && x && x !== '?' ? x : null);
    const elo = (...xs) => { for (const x of xs) { const n = Math.round(+x); if (x != null && x !== '' && Number.isFinite(n) && n > 0) return n; } return null; };
    return {
      w: { name: nm(m.white) || nm(h.White) || 'White', elo: elo(m.whiteElo, h.WhiteElo) },
      b: { name: nm(m.black) || nm(h.Black) || 'Black', elo: elo(m.blackElo, h.BlackElo) },
    };
  }

  function mySide(g) {
    const me = ctx.myNames().map((x) => x.toLowerCase());
    const p = players(g);
    if (me.includes(p.w.name.toLowerCase())) return 'w';
    if (me.includes(p.b.name.toLowerCase())) return 'b';
    return null;
  }

  function gameLine(g) {
    const p = players(g);
    const elo = (x) => (x.elo ? ` (${x.elo})` : '');
    const from = g.meta?.from === 'games' ? 'from My games' : { play: 'from Play', paste: 'pasted', loaded: 'from Set up' }[g.origin];
    return `${p.w.name}${elo(p.w)} – ${p.b.name}${elo(p.b)} · ${g.moves.length} moves (plies) ${from}${openingName(g.headers) ? ' · ' + openingName(g.headers) : ''}`;
  }

  function describeSource() {
    const have = available();
    for (const b of ctx.$$('#reviewSrc button')) b.disabled = b.dataset.src !== 'paste' && !have[b.dataset.src];
    if (R.src !== 'paste' && !have[R.src]) R.src = have.loaded ? 'loaded' : have.play ? 'play' : 'paste';
    ctx.setSeg('reviewSrc', 'src', R.src);
    $('reviewPaste').hidden = R.src !== 'paste';
    const g = sourceGame();
    const el = $('reviewWhat');
    if (!g) {
      el.className = 'field-note warn';
      el.innerHTML = R.src === 'paste' && (have.loaded || have.play)
        ? 'Paste a game\'s moves above to review it, or pick a game from Set up or Play.'
        : 'No game to review yet. Paste its moves above, import one from chess.com or lichess in <button class="linkish" data-goto-setup-moves>Set up</button>, or play one in Play.';
      $('reviewRun').disabled = true;
      syncSetup(null);
      return;
    }
    $('reviewRun').disabled = false;
    el.className = 'field-note';
    el.textContent = sourceLine(g);
    syncSetup(g);
  }

  function sourceLine(g) {
    const from = g.meta?.from === 'games' ? 'From My games' : { play: 'From Play', paste: 'Pasted', loaded: 'From Set up' }[g.origin];
    const p = players(g);
    const elo = [p.w.elo, p.b.elo].some(Boolean) ? ` · ${p.w.elo || '?'} vs ${p.b.elo || '?'}` : '';
    return `${from}${elo}${openingName(g.headers) ? ' · ' + openingName(g.headers) : ''}`;
  }

  function depthName(nodes) {
    return Object.values(DEPTHS).find((d) => d.nodes === nodes)?.label || '';
  }

  function syncSetup(g) {
    const res = R.result;
    const same = !!(g && res && res.sig === sigOf(g));
    const p = g ? players(g) : null;
    const moves = g ? Math.ceil(g.moves.length / 2) : 0;
    $('reviewRun').textContent = same ? (res.nodes === DEPTHS[R.depth].nodes ? 'Review again' : `Review again at ${DEPTHS[R.depth].label}`) : 'Review the game';
    $('reviewRun').disabled = !g;
    $('reviewSummary').textContent = g ? `${p.w.name} – ${p.b.name} · ${moves} move${moves === 1 ? '' : 's'} · ${same ? depthName(res.nodes) : DEPTHS[R.depth].label}` : 'Pick a game to review';
    const key = `${g ? sigOf(g) : ''}|${res?.sig || ''}`;
    if (R.foldKey !== key) {
      const was = R.foldKey || '';
      R.foldKey = key;
      if (!g) $('reviewSetup').open = true;
      else if (same && !was.endsWith('|' + res.sig)) $('reviewSetup').open = false;
    }
    const run = $('reviewRun').closest('.row');
    const home = same ? $('reviewSetup').querySelector('.fold-body') : $('reviewGo');
    if (run.parentElement !== home) home.append(run);
  }

  function readPaste() {
    const text = $('reviewPasteText').value;
    const note = $('reviewPasteNote');
    note.className = 'field-note';
    if (!text.trim()) { R.paste = null; note.textContent = ''; describeSource(); renderOut(); return; }
    if (ctx.looksLikeLink(text)) {
      R.paste = null;
      note.innerHTML = 'That looks like a game link. <button class="linkish" data-rv-import>Import it</button> and it will be ready to review.';
      describeSource();
      return;
    }
    let r = ctx.parseGame(text), fromSetup = false;
    const setup = ctx.setupFen();
    if ((!r.ok || !r.moves?.length) && setup && fenKey(setup) !== fenKey(ctx.startFen)) {
      const alt = ctx.parseGame(`[FEN "${setup}"]\n${text}`);
      if (alt.ok && alt.moves.length) { r = alt; fromSetup = true; }
    }
    if (!r.ok || !r.moves.length) {
      R.paste = null;
      note.className = 'field-note warn';
      note.textContent = (r.ok ? r.error : r.error) || 'No moves found in that text yet.';
      describeSource();
      return;
    }
    R.paste = { text, start: r.start_fen, moves: r.moves, headers: r.headers || {}, at: Date.now() };
    R.src = 'paste';
    R.pickedAt = Date.now();
    const n = r.moves.length;
    note.className = 'field-note' + (r.error ? ' warn' : '');
    note.textContent = [`Read ${n} move${n === 1 ? '' : 's'} (plies)${fromSetup ? ', played from the Set up position' : ''}.`, r.error, ...(r.warnings || [])].filter(Boolean).join(' ');
    describeSource();
    renderOut();
  }

  async function evalPosition(engine, fen, nodes, net) {
    const key = fenKey(fen) + '|' + nodes;
    const hit = R.cache.get(key);
    if (hit && (!hit.net || hit.net === net)) return hit;
    const inf = info(fen);
    let out;
    if (inf.outcome?.kind === 'checkmate') out = { lines: [{ mate: -1, pv: [] }] };
    else if (inf.outcome) out = { lines: [{ cp: 0, pv: [] }] };
    else {
      const r = await engine.go(fen, { nodes, multipv: Math.min(2, inf.legal.length), keep: true, relative: true });
      if (r.stopped) throw new Error('cancelled');
      const lines = r.lines.filter((l) => l.cp != null || l.mate != null).map((l) => ({ cp: l.cp, mate: l.mate, pv: l.pv || [] }));
      if (!lines.length) throw new Error('Stockfish returned no score');
      out = { lines, best: r.best, net };
    }
    if (R.cache.size > 6000) R.cache.delete(R.cache.keys().next().value);
    R.cache.set(key, out);
    return out;
  }

  const settle = (p, ms) => new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(null); });
  });

  const liteNote = (why) => `The full network couldn't start on this device (${whyFull(why)}), so this review used the lite one.`;

  async function evaluateAll(runState, positions, plan, live, tick) {
    for (;;) {
      const todo = [];
      positions.forEach((_, i) => { if (!runState.evals[i]) todo.push(i); });
      const made = [];
      let netTrouble = null, alive = plan.k, lastErr = null;
      const misses = new Map();
      const make = (slot) => {
        const e = new Engine('review' + slot, { net: runState.net, threads: plan.threads, hash: 32 }, { strict: true, priority: 3 });
        made.push(e);
        runState.engines = made;
        return e;
      };
      const worker = async (slot) => {
        let e = make(slot);
        try {
          while (live() && !netTrouble) {
            const i = todo.shift();
            if (i == null) return;
            try {
              runState.evals[i] = await evalPosition(e, positions[i], runState.nodes, runState.net);
              runState.done++;
              runState.phase = 'running';
              tick();
            } catch (err) {
              if (!live() || netTrouble) return;
              todo.unshift(i);
              if (err instanceof NetError) { netTrouble = err.reason; for (const x of made) x.terminate(); return; }
              lastErr = err;
              const n = (misses.get(i) || 0) + 1;
              misses.set(i, n);
              e.terminate();
              runState.restarts++;
              if (n > 1) return;
              e = make(slot);
              tick();
            }
          }
        } finally {
          e.terminate();
          alive--;
        }
      };
      await Promise.allSettled(Array.from({ length: plan.k }, (_, slot) => worker(slot)));
      for (const e of made) e.terminate();
      if (!live()) return;
      if (netTrouble && runState.net === 'full') {
        runState.net = 'lite';
        runState.note = liteNote(netTrouble);
        runState.evals = new Array(positions.length);
        runState.done = 0;
        plan = await ctx.searchPlan({ net: 'lite' });
        runState.k = plan.k;
        runState.threads = plan.threads;
        runState.t0 = performance.now();
        tick();
        continue;
      }
      const left = positions.filter((_, i) => !runState.evals[i]).length;
      if (left && !alive) {
        runState.status = 'error';
        const at = [...misses.keys()].sort((a, b) => a - b)[0];
        runState.error = at > 0 ? `Stockfish kept stopping at ${moveLabelAt(runState.g, at)}${lastErr?.message && lastErr.message !== 'cancelled' ? ` (${lastErr.message})` : ''}. Try again, or pick a lighter depth.` : (lastErr?.message && lastErr.message !== 'cancelled' ? lastErr.message : 'Stockfish kept stopping. Try again.');
      }
      return;
    }
  }

  function moveLabelAt(g, i) {
    const m = g.moves[i - 1];
    if (!m) return 'the start';
    const fen = i > 1 ? g.moves[i - 2].fen : g.start;
    const parts = fen.split(' ');
    const num = +(parts[5] || 1) || 1;
    return parts[1] === 'w' ? `${num}. ${m.s}` : `${num}… ${m.s}`;
  }

  function analyseWith(g, evals, book, names) {
    return analyse(g, evals, { book, replay: ctx.replay, legalCount: (f) => info(f).legal.length, legalMoves: (f) => info(f).legal.map((m) => m.u), names });
  }

  async function run({ again = true } = {}) {
    const g = sourceGame();
    if (!g) return;
    const nodes = DEPTHS[R.depth].nodes;
    const done = R.result && R.result.sig === sigOf(g) && R.result.nodes === nodes && !(R.run && R.run.status === 'running');
    if (done && !again) {
      if (g.origin === 'loaded' && g.pick != null) R.ply = Math.max(0, Math.min(g.pick, R.result.per.length));
      if (R.wantView) R.view = R.wantView;
      R.wantView = null;
      R.retry = null;
      R.explore = null;
      describeSource();
      renderOut();
      ctx.render();
      return;
    }
    stop();
    const positions = [g.start, ...g.moves.map((m) => m.fen)];
    const runState = { g, nodes, engines: [], evals: new Array(positions.length), done: 0, total: positions.length, status: 'running', t0: performance.now(), net: null, note: '', restarts: 0, phase: 'starting' };
    const keep = R.result && R.result.sig === sigOf(g) ? R.result : null;
    runState.keep = !!keep;
    R.run = runState;
    if (!keep) {
      R.result = null;
      R.retry = null;
      R.practiceSide = null;
      R.fixed = new Map();
      R.showBest = false;
      R.explore = null;
      R.ply = g.origin === 'loaded' ? g.pick ?? g.moves.length : g.moves.length;
    }
    R.jobs = new Map();
    $('reviewRun').hidden = true;
    $('reviewStop').hidden = false;
    renderOut();
    const extras = Promise.all([settle(ctx.loadBook(), 20000), settle(loadOpeningNames(), 20000)]);
    const tick = throttle(() => {
      if (R.run !== runState || runState.status !== 'running') return;
      if (R.result) { const bar = $('rvRerun'); if (bar) bar.outerHTML = rerunHtml(runState); else renderOut(); } else renderOut();
    }, 250);
    const live = () => R.run === runState && runState.status === 'running';
    ctx.keepAwake?.(runState, true);
    try {
      const plan = await ctx.searchPlan();
      if (live()) {
        runState.net = plan.net;
        if (plan.why && plan.why !== 'unavailable' && ctx.engineSettings().searchNet === 'full') runState.note = liteNote(plan.why);
        runState.k = plan.k;
        runState.threads = plan.threads;
        tick();
        await evaluateAll(runState, positions, plan, live, tick);
      }
    } catch (err) {
      if (live()) { runState.status = 'error'; runState.error = err?.message || String(err); }
    } finally {
      ctx.keepAwake?.(runState, false);
    }
    for (const e of runState.engines) e.terminate();
    const [book, names] = await extras;
    if (R.run !== runState) return;
    $('reviewRun').hidden = false;
    $('reviewStop').hidden = true;
    if (runState.done < positions.length || runState.status !== 'running') {
      if (runState.status === 'running') runState.status = 'stopped';
      R.wantView = null;
      renderOut();
      return;
    }
    runState.status = 'done';
    const res = analyseWith(g, runState.evals, book, names);
    res.evals = runState.evals;
    res.book = book;
    res.nodes = nodes;
    res.net = runState.net;
    res.note = runState.note;
    res.sig = sigOf(g);
    res.openings = openingTrail(names, res.positions);
    const last = res.positions[res.positions.length - 1];
    res.mate = info(last).outcome?.kind === 'checkmate' ? mateName(last) : null;
    res.players = players(g);
    res.me = mySide(g);
    res.game = g;
    const firstOut = res.per.findIndex((p) => p.kind !== 'book');
    res.lastBook = firstOut > 0 ? firstOut - 1 : firstOut === -1 && res.per.length ? res.per.length - 1 : null;
    for (const p of res.per) {
      if (p.kind === 'tricky') p.answer = sanOf(res.positions[p.i + 1], p.inputs.oppBestU);
      if (p.kind === 'great' && p.second?.u) p.secondSan = sanOf(res.positions[p.i], p.second.u);
    }
    const was = R.result;
    R.result = res;
    if (!(keep && was === keep)) R.view = R.wantView || 'report';
    else { R.ply = Math.min(R.ply, res.per.length); R.explore = null; if (R.retry && R.retry.ply > res.per.length) R.retry = null; }
    R.wantView = null;
    if (res.me && !(keep && was === keep)) ctx.setOrientation(res.me === 'b' ? 'black' : 'white');
    remember(g, res);
    logActivity('reviews');
    const pl = res.players;
    res.collected = collectFromReview(res, { title: `${pl.w.name} – ${pl.b.name}`, url: g.meta?.url || null, result: g.headers?.Result || null });
    describeSource();
    renderOut();
    ctx.render();
    enrichThreats(res);
  }

  function rerunHtml(run) {
    const pct = Math.round((run.done / run.total) * 100);
    const d = R.download && run.done === 0 && run.net === 'full' ? R.download : null;
    const what = d ? `downloading the full network first (${Math.round((d.percent || 0) * 100)}%)` : run.done === 0 ? 'starting Stockfish' : `${pct}%`;
    const bar = d ? `<i style="width:${Math.round((d.percent || 0) * 100)}%;animation:none"></i>` : run.done === 0 ? '<i></i>' : `<i style="width:${pct}%;animation:none"></i>`;
    return `<div class="progress rv-rerun" id="rvRerun"><span>Reviewing again at ${esc(depthName(run.nodes))}: ${what}. This review stays until the new one is ready.</span><div class="bar">${bar}</div></div>`;
  }

  function sanOf(fen, u) {
    if (!u) return null;
    try { return ctx.replay(fen, [u])[0]?.s || null; } catch { return null; }
  }

  async function enrichThreats(res) {
    for (const p of res.per) {
      if (R.result !== res) return;
      if (!isError(p)) continue;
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
      return { accuracy: s.accuracy, blunders: s.blunders, mistakes: s.mistakes, inaccuracies: s.inaccuracies, misses: s.misses, brilliant: s.brilliant, great: s.great,
        acpl: s.acpl, phases: s.phases, motifs: s.motifs, threats: res.per.filter((p) => p.mover === c && p.why?.ignoresThreat).length };
    };
    keepReview({
      id, at: Date.now(), white: p.w.name, black: p.b.name, me: res.me, url: g.meta?.url || null,
      site: g.meta?.site || null, opening: res.openings?.[res.openings.length - 1]?.name || openingName(g.headers), plies: g.moves.length,
      result: g.headers?.Result || null, w: side('w'), b: side('b'),
    });
  }

  function progressHtml(run) {
    const pctDone = Math.round((run.done / run.total) * 100);
    const secs = (performance.now() - run.t0) / 1000;
    const eta = run.done > 2 ? Math.round((secs / run.done) * (run.total - run.done)) : null;
    if (run.status === 'error') return `<p class="msg bad">The review stopped: ${esc(run.error)}</p>`;
    if (run.status === 'stopped') return `<p class="msg warn">Review stopped after ${run.done} of ${run.total} positions.</p>`;
    const note = run.note ? `<p class="msg warn small">${esc(run.note)}</p>` : '';
    if (R.download && run.done === 0 && run.net === 'full') {
      const d = R.download, mb = (n) => Math.round((n || 0) / 1048576), pct = Math.round((d.percent || 0) * 100);
      return `<div class="progress"><span>Downloading Stockfish's full network first: ${mb(d.loaded)} of ${mb(d.total)} MB (${pct}%). It's kept in this browser, so this only happens once; the review starts as soon as it's in.</span><div class="bar"><i style="width:${pct}%;animation:none"></i></div></div>`;
    }
    if (run.done === 0) return note + `<div class="progress"><span>Starting Stockfish${run.net === 'full' ? ' with the full network' : ''}…</span><div class="bar"><i></i></div></div>`;
    const k = run.k || 1, how = run.threads > 1 ? ` · ${run.threads} threads` : k > 1 ? ` · ${k} engines in parallel` : '';
    const again = run.restarts ? ` · Stockfish restarted ${run.restarts === 1 ? 'once' : run.restarts + ' times'}` : '';
    return note + `<div class="progress"><span>Stockfish is looking at position ${run.done} of ${run.total} (${pctDone}%)${eta != null ? ` · about ${eta} s left` : ''}${how}${again}</span><div class="bar"><i style="width:${pctDone}%;animation:none"></i></div></div>`;
  }

  function renderOut() {
    const out = $('reviewOut');
    const run = R.run;
    if (!run) { out.replaceChildren(); return; }
    if (!R.result) { patchOut(out, progressHtml(run)); return; }
    const res = R.result;
    R.lineReg = [];
    R.want = new Set();
    const tabs = `<div class="rv-viewbar"><div class="seg rv-tabs" id="rvView" role="tablist" aria-label="Review view"><button role="tab" data-view="report" aria-selected="${R.view === 'report'}">Report</button><button role="tab" data-view="moves" aria-selected="${R.view === 'moves'}">Move by move</button></div></div>`;
    const again = run.keep && run.status === 'running' ? rerunHtml(run) : run.keep && run.status === 'error' ? `<p class="msg bad">Reviewing again stopped: ${esc(run.error)}</p>` : '';
    const box = $('rvMoves');
    const was = box ? [box.scrollLeft, box.scrollTop] : null;
    const fresh = patchOut(out, staleHtml(res) + again + tabs + (R.view === 'report' ? reportHtml(res) : movesViewHtml(res)));
    const isNew = (el) => !!el && fresh.some((n) => n === el || n.contains(el));
    for (const g of out.querySelectorAll('.rv-graph,.rv-clock')) if (isNew(g)) bindGraph(g, res.per.length);
    const list = $('rvMoves');
    if (R.view === 'moves' && isNew(list)) {
      if (was) [list.scrollLeft, list.scrollTop] = was;
      scrollMoveIntoView();
    }
  }

  function patchOut(out, html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    const next = [...t.content.childNodes];
    const cur = [...out.childNodes];
    const focus = document.activeElement;
    const key = focus && focus !== out && out.contains(focus) ? focusKey(focus) : null;
    let fresh = [];
    if (next.length !== cur.length) { out.replaceChildren(...next); fresh = next; }
    else next.forEach((n, i) => { if (!cur[i].isEqualNode(n)) { out.replaceChild(n, cur[i]); fresh.push(n); } });
    if (key && !out.contains(focus)) out.querySelector(key)?.focus({ preventScroll: true });
    return fresh;
  }

  function focusKey(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    const data = [...el.attributes].filter((a) => a.name.startsWith('data-')).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
    return data ? el.tagName.toLowerCase() + data : null;
  }

  function staleHtml(res) {
    const g = sourceGame();
    if (!g || sigOf(g) === res.sig) return '';
    return `<div class="banner rv-stale" role="status"><p>This review is of an earlier game. Press <b>Review the game</b> above for the one selected now: ${esc(gameLine(g))}.</p></div>`;
  }

  function reportHtml(res) {
    return (res.note ? `<p class="msg warn small">${esc(res.note)}</p>` : '') + coachHtml(res) + accuracyHtml(res)
      + `<div class="row rv-start"><button class="primary" data-rv="start">Start review</button><button data-rv="copy">Copy moves</button></div>`
      + graphHtml(res) + tableHtml(res) + phasesHtml(res) + openingHtml(res)
      + momentsHtml(res) + (res.clocks ? clockHtml(res) : '') + practiceHtml(res);
  }

  function movesViewHtml(res) {
    return graphHtml(res) + movesHtml(res) + currentHtml(res) + settingsHtml();
  }

  function moveLabel(res, i) {
    const parts = res.positions[0].split(' ');
    const ply = i + (parts[1] === 'b' ? 1 : 0);
    const num = +(parts[5] || 1) + Math.floor(ply / 2);
    return `${num}${ply % 2 ? '…' : '.'} ${res.per[i].san}`;
  }

  const nag = (p) => NAG[p?.kind] || '';

  function coachLine(res) {
    const n = res.per.length, W = res.whiteWin;
    const result = res.game.headers?.Result;
    const end = W[n];
    const winner = result === '1-0' ? 'w' : result === '0-1' ? 'b' : result === '1/2-1/2' ? 'draw'
      : res.mate ? res.per[n - 1].mover : end >= 85 ? 'w' : end <= 15 ? 'b' : null;
    const name = (c) => res.players[c].name;
    const other = (c) => (c === 'w' ? 'b' : 'w');
    let swaps = 0, side = null;
    for (const w of W) {
      const s = w >= 65 ? 'w' : w <= 35 ? 'b' : null;
      if (s && side && s !== side) swaps++;
      if (s) side = s;
    }
    const worst = res.per.filter((p) => p.tag === 'blunder' || p.tag === 'mistake' || p.tag === 'miss').sort((a, b) => (b.wb - b.wa) - (a.wb - a.wa))[0];
    const brilliant = res.per.find((p) => p.kind === 'brilliant');
    const great = res.per.filter((p) => p.kind === 'great');
    const accs = [res.sides.w.accuracy, res.sides.b.accuracy];
    const out = [];
    if (winner === 'draw') out.push(swaps ? `The lead changed hands ${swaps === 1 ? 'once' : `${swaps} times`}, and it still ended level.` : 'Neither side could break through.');
    else if (winner) {
      const ahead = W.slice(1).filter((w) => (winner === 'w' ? w >= 65 : w <= 35)).length / Math.max(1, n);
      if (swaps >= 2) out.push(`A see-saw game: the advantage changed hands ${swaps} times before ${name(winner)} came out on top.`);
      else if (ahead > 0.6) out.push(`${name(winner)} was in control for most of the game.`);
      else if (worst && worst.mover === other(winner)) out.push(`It was close until ${moveLabel(res, worst.i)}${nag(worst)}, which handed ${name(winner)} the game.`);
      else out.push(`${name(winner)} edged a hard-fought game.`);
    } else if (worst) out.push(`The biggest swing was ${moveLabel(res, worst.i)}${nag(worst)}.`);
    if (brilliant) out.push(`${moveLabel(res, brilliant.i)}!! was the move of the game.`);
    else if (accs.every((a) => a != null && a >= 90)) out.push(`Both sides played accurately (${accs[0].toFixed(0)}% and ${accs[1].toFixed(0)}%).`);
    else if (great.length) out.push(`${great.length === 1 ? `${moveLabel(res, great[0].i)}! was the one move that kept the game on track` : `${great.length} great moves kept the game on track`}.`);
    else if (worst && !out.some((t) => t.includes(moveLabel(res, worst.i)))) out.push(`The costliest moment was ${moveLabel(res, worst.i)}${nag(worst)}.`);
    return out.slice(0, 2).join(' ');
  }

  function coachHtml(res) {
    const line = coachLine(res);
    return line ? `<div class="rv-coach"><span class="rv-coach-mark" aria-hidden="true">${classIcon(res.per.some((p) => p.kind === 'brilliant') ? 'brilliant' : 'best', 26)}</span><p>${esc(line)}</p></div>` : '';
  }

  function adjusted(res) {
    return gameAccuracy(res.whiteWin, sideOf(res.positions[0]), R.fixed);
  }

  function accuracyHtml(res) {
    const adj = R.fixed.size ? adjusted(res) : null;
    const box = (c) => {
      const s = res.sides[c], p = res.players[c];
      const theirs = c === 'w' ? res.game.meta?.accuracy?.white : res.game.meta?.accuracy?.black;
      const a = adj?.[c];
      return `<div class="rv-side rv-accbox ${c}${res.me === c ? ' me' : ''}">
        <div class="rv-name"><span class="rv-dot ${c}"></span>${esc(p.name)}${p.elo ? ` <span class="muted">(${esc(String(p.elo))})</span>` : ''}${res.me === c ? ' <span class="tag yours">You</span>' : ''}</div>
        <div class="rv-acc">${s.accuracy == null ? '–' : s.accuracy.toFixed(1)}</div>
        <div class="muted small">accuracy${a != null && s.accuracy != null && Math.abs(a - s.accuracy) >= 0.05 ? ` · <b>${a.toFixed(1)}</b> with your retries` : ''}${theirs != null ? ` · ${esc(res.game.meta.site)} said ${theirs.toFixed(1)}` : ''}</div>
      </div>`;
    };
    return `<div class="rv-sum">${box('w')}${box('b')}</div>`;
  }

  function tableHtml(res) {
    const rows = TABLE_ORDER.map((k) => {
      const cell = (c) => {
        const n = res.sides[c].counts[k] || 0;
        return n
          ? `<button class="rv-cnt" data-rv-jump="${k}|${c}" style="--k:${CLASS_COLOR[k]}" aria-label="${n} ${CLASSES[k].name} move${n === 1 ? '' : 's'} by ${esc(res.players[c].name)}: show ${n === 1 ? 'it' : 'them'}">${n}</button>`
          : '<span class="rv-cnt zero" aria-label="none">0</span>';
      };
      return `<tr><td>${cell('w')}</td><th scope="row"><span class="rv-kname">${classIcon(k, 18)}${CLASSES[k].name}</span></th><td>${cell('b')}</td></tr>`;
    }).join('');
    return `<table class="rv-classes"><thead><tr><th scope="col">${esc(res.players.w.name)}</th><th scope="col"><span class="sr-only">Move type</span></th><th scope="col">${esc(res.players.b.name)}</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function phasesHtml(res) {
    const icon = (c, ph) => {
      const s = res.sides[c].phases[ph];
      if (!s) return '<span class="muted" aria-label="not reached">–</span>';
      const mine = res.per.filter((p) => p.mover === c && p.phase === ph);
      const k = mine.some((p) => p.kind === 'book') && mine.every((p) => p.kind === 'book' || p.kind === 'forced') ? 'book' : phaseKind(s.acc);
      const tip = `${CLASSES[k].name}: ${s.acc.toFixed(0)}% average move accuracy${s.errors ? `, ${s.errors} mistake${s.errors > 1 ? 's' : ''} or worse` : ''}`;
      return `<span class="rv-ph" title="${tip}" aria-label="${tip}">${classIcon(k, 22)}</span>`;
    };
    const rows = PHASES.map(([ph, label]) => `<tr><td>${icon('w', ph)}</td><th scope="row">${label}</th><td>${icon('b', ph)}</td></tr>`).join('');
    return `<table class="rv-phases" aria-label="How each phase went"><tbody>${rows}</tbody></table>`;
  }

  function openingHtml(res) {
    const named = res.openings?.[res.openings.length - 1];
    const opening = named
      ? `<b>${esc(openingText(named))}</b>${named.at < res.per.length ? ` <span class="muted">(named through ${esc(moveLabel(res, Math.max(0, named.at - 1)))})</span>` : ''}. `
      : openingName(res.game.headers) ? `${esc(openingName(res.game.headers))}. ` : '';
    const book = res.lastBook != null ? `The book moves ran until ${moveLabel(res, res.lastBook)}.` : '';
    const end = res.mate ? `<p class="field-note rv-mate">${colorName(res.per[res.per.length - 1].mover)} won with ${esc(res.mate.phrase)} (${esc(moveLabel(res, res.per.length - 1))}). ${esc(res.mate.about)}</p>` : '';
    return (opening || book ? `<p class="field-note rv-open-note">${opening}${esc(book)}</p>` : '') + end;
  }

  function graphHtml(res) {
    const W = 440, H = R.view === 'moves' ? 64 : 120, n = res.per.length;
    const x = (i) => (n ? (i / n) * W : 0);
    const y = (w) => H - (w / 100) * H;
    const pts = res.whiteWin.map((w, i) => `${x(i).toFixed(1)},${y(w).toFixed(1)}`);
    const area = `M0,${H} L${pts.join(' L')} L${x(n).toFixed(1)},${H} Z`;
    const keyed = res.per.filter((p) => KEY_KINDS.has(p.kind));
    const marks = keyed.map((p) => `<circle class="dot" fill="${CLASS_COLOR[p.kind]}" cx="${x(p.i + 1).toFixed(1)}" cy="${y(res.whiteWin[p.i + 1]).toFixed(1)}" r="${p.kind === 'inaccuracy' ? 3.5 : 4.5}"/>`).join('');
    const mids = [res.phaseStart.mid, res.phaseStart.end].filter((v) => v != null && v > 0 && v < n)
      .map((v) => `<line class="phase" x1="${x(v)}" x2="${x(v)}" y1="0" y2="${H}"/>`).join('');
    const present = TABLE_ORDER.filter((k) => KEY_KINDS.has(k) && keyed.some((p) => p.kind === k));
    const legend = present.map((k) => `<span>${classIcon(k, 12)}${CLASSES[k].name.toLowerCase()}</span>`).join('');
    return `<figure class="rv-fig">${R.view === 'moves' ? '' : `<figcaption class="muted small">White's winning chances, move by move <span class="legend">${legend}</span></figcaption>`}
      <div class="rv-graph" role="img" aria-label="Evaluation graph. Use the move list to step through the game.">
      <svg viewBox="0 0 ${W} ${H}"><rect class="bg" width="${W}" height="${H}" rx="6"/><path class="area" d="${area}"/>
      <line class="mid" x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}"/>${mids}${R.view === 'moves' ? `<line class="cur" x1="${x(R.ply)}" x2="${x(R.ply)}" y1="0" y2="${H}"/>` : ''}${marks}</svg>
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
        ? `<rect class="tw${isError(p) ? ' err' : ''}" x="${xx.toFixed(1)}" y="${(mid - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1"/>`
        : `<rect class="tb${isError(p) ? ' err' : ''}" x="${xx.toFixed(1)}" y="${mid.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1"/>`;
    }).join('');
    const tc = res.tc ? ` · ${Math.round(res.tc.base / 60)} min${res.tc.inc ? ` + ${res.tc.inc} s` : ''}` : '';
    const low = (c) => res.sides[c].time && Number.isFinite(res.sides[c].time.lowest) ? clockText(res.sides[c].time.lowest) : '–';
    return `<figure class="rv-fig"><figcaption class="muted small">Time spent on each move${tc}: White above the line, Black below; mistakes and worse outlined in red</figcaption>
      <div class="rv-clock" role="img" aria-label="Time per move chart">
      <svg viewBox="0 0 ${W} ${H}"><line class="mid" x1="0" x2="${W}" y1="${mid}" y2="${mid}"/>${bars}</svg>
      <div class="tip" hidden></div></div>
      <p class="field-note">Lowest clock: ${esc(res.players.w.name)} ${low('w')}, ${esc(res.players.b.name)} ${low('b')}.</p></figure>`;
  }

  function bestText(res, p) {
    if (!p.bestSan || p.best === p.u) return '';
    return `<b>${esc(p.bestSan)}</b>${p.bestLine?.length > 1 ? `, with ${esc(lineText(res, p.i, p.bestLine))}` : ''}`;
  }

  function explainMove(res, p) {
    const mover = colorName(p.mover), them = colorName(p.mover === 'w' ? 'b' : 'w');
    const best = bestText(res, p);
    const x = p.inputs || {};
    switch (p.kind) {
      case 'brilliant': {
        const s = p.sac;
        const what = s ? `the ${PIECE[s.piece] || 'piece'} on ${s.sq}` : 'material';
        return `${mover} gives up ${what}, and it holds up: ${p.best === p.u ? 'this is Stockfish\'s first choice' : 'it is as good as Stockfish\'s first choice'}.`;
      }
      case 'great': {
        const band = (e) => (e >= 0.7 ? 2 : e < 0.3 ? 0 : 1);
        const turned = x.epSecond != null && band(x.epBefore) !== band(x.epSecond);
        const keeps = x.epBefore >= 0.7 ? `keeps ${mover} winning` : x.epBefore >= 0.3 ? `keeps ${mover} in the game` : `keeps ${mover}'s hopes alive`;
        return `${turned ? `The only move that ${keeps}` : 'Far stronger than anything else'}${p.secondSan ? `: the next best, ${esc(p.secondSan)}, would drop ${mover}'s chances to ${pct(winPercent(p.second.score))}` : ''}.`;
      }
      case 'tricky':
        return `Not quite the best${best ? ` (${best} was)` : ''}, but it sets ${them} a problem: ${p.answer ? `only ${esc(p.answer)} keeps ${them} afloat` : `${them} has just one good answer`}, and the natural replies go wrong.`;
      case 'best': return 'Stockfish\'s choice.';
      case 'excellent': return best ? `Nearly as good as Stockfish's choice, ${best}.` : 'Nearly as good as Stockfish\'s choice.';
      case 'good': return best ? `A sound move. Stockfish preferred ${best}.` : 'A sound move.';
      case 'book': {
        const o = res.openings?.[p.ply];
        return `A known opening move${o ? `: ${esc(openingText(o))}${o.exact ? '' : ' (out of the named lines)'}` : ''}.`;
      }
      case 'forced': return 'The only legal move.';
      case 'miss': {
        const prev = p.i > 0 ? res.per[p.i - 1] : null;
        return `${prev ? `${them} had just slipped with ${esc(moveLabel(res, prev.i))}, and ` : ''}${best ? `${best} would have kept ${mover} winning` : `${mover} had a winning chance here`}. After this, ${mover}'s chances are back to ${pct(p.wa)}.`;
      }
      default: {
        let t = p.why?.text ? `${esc(p.why.text)} ` : '';
        t += `<span class="muted">${mover}'s winning chances ${pct(p.wb)} → ${pct(p.wa)}.${best ? ` Best was ${best}.` : ''}</span>`;
        return t;
      }
    }
  }

  const scOf = (l) => (l.mate != null ? { mate: l.mate } : { cp: l.cp ?? 0 });
  const flip = (sc) => (sc.mate != null ? { mate: -sc.mate } : { cp: -(sc.cp ?? 0) });

  function job(key, fn) {
    R.want?.add(key);
    const had = R.jobs.get(key);
    if (had && !(had.status === 'failed' && had.tries < 2 && Date.now() - had.at > 4000)) return had;
    const j = { status: 'running', value: null, tries: (had?.tries || 0) + 1, at: Date.now() };
    R.jobs.set(key, j);
    const res = R.result;
    (R.chain = (R.chain || Promise.resolve()).then(async () => {
      if (R.result !== res) { j.status = 'failed'; j.at = Date.now(); return; }
      if (R.want && !R.want.has(key)) { R.jobs.delete(key); return; }
      try { j.value = await fn(); j.status = 'done'; } catch { j.status = 'failed'; j.at = Date.now(); }
      if (R.result === res && !R.retry) renderOut();
    }));
    return j;
  }

  function explainFor(res, p) {
    if (p.exp) return p.exp;
    const fen = res.positions[p.i], after = res.positions[p.i + 1];
    const e0 = res.evals?.[p.i], e1 = res.evals?.[p.i + 1];
    const them = p.mover === 'w' ? 'b' : 'w';
    const prev = p.i > 0 ? { fen: res.positions[p.i - 1], u: res.per[p.i - 1].u } : null;
    const nar = (from, l, side, pr) => (l?.pv?.length ? narrateLine(from, l.pv, { replay: ctx.replay, info, score: scOf(l), side, prev: pr }) : null);
    const out = { does: describeMove(fen, { u: p.u, s: p.san, fen: after }, info).text };
    out.best = nar(fen, e0?.lines?.[0], p.mover, prev);
    out.second = nar(fen, e0?.lines?.[1], p.mover, prev);
    out.reply = nar(after, e1?.lines?.[0], them, { fen, u: p.u });
    out.reply2 = nar(after, e1?.lines?.[1], them, { fen, u: p.u });
    out.notes = positionNotes(after);
    p.exp = out;
    return out;
  }

  function lineHtml(nar, title = '') {
    if (!nar) return '';
    const id = R.lineReg.push(nar) - 1;
    const fen = nar.steps[0].before;
    const parts = fen.split(' ');
    let ply = parts[1] === 'b' ? 1 : 0;
    const base = +(parts[5] || 1) || 1;
    const chips = nar.moves.map((m, k) => {
      const num = base + Math.floor(ply / 2);
      const label = ply % 2 === 0 ? `${num}. ${m.s}` : k === 0 ? `${num}… ${m.s}` : m.s;
      ply++;
      const on = !!R.explore && R.explore.k === k && R.explore.fen === nar.steps[0].before && R.explore.line.length === nar.moves.length && R.explore.line.every((x, i) => x.u === nar.moves[i].u);
      return `<button class="rv-chip${on ? ' on' : ''}" data-xl="${id}:${k}" aria-label="Show the position after ${esc(label)}">${esc(label)}</button>`;
    }).join('');
    const ev = nar.score ? `<span class="rv-line-ev">${esc(scoreText(nar.score, nar.side))}</span>` : '';
    return `<div class="rv-line">${title ? `<p class="rv-line-title">${title}</p>` : ''}<div class="rv-chips">${ev}${chips}</div><p class="rv-line-text">${esc(nar.text)}</p></div>`;
  }

  function acceptHtml(res, p) {
    const s = p.sac;
    if (!s) return '';
    const after = res.positions[p.i + 1];
    const them = colorName(p.mover === 'w' ? 'b' : 'w');
    const takes = info(after).legal.filter((m) => m.u.slice(2, 4) === s.sq);
    if (!takes.length) return '';
    const pv = res.evals?.[p.i + 1]?.lines?.[0]?.pv || [];
    if (pv[0] && pv[0].slice(2, 4) === s.sq) {
      const nar = narrateLine(after, pv, { replay: ctx.replay, info, score: flip(scOf(res.evals[p.i + 1].lines[0])), side: p.mover, prev: { fen: res.positions[p.i], u: p.u } });
      return lineHtml(nar, `If ${them} takes the ${PIECE[s.piece]}`);
    }
    const map = mapOf(after);
    const take = takes.map((m) => ({ ...m, v: ({ p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 })[(map.get(m.u.slice(0, 2)) || 'k').toLowerCase()] })).sort((a, b) => a.v - b.v)[0];
    const r = ctx.apply(after, take.u);
    if (!r.ok) return '';
    const j = job(`accept|${r.fen}`, async () => lineOf(r.fen, { nodes: Math.min(600000, res.nodes || 400000) }));
    if (j.status === 'running') return `<p class="rv-line-title muted">If ${them} takes the ${PIECE[s.piece]} (${esc(sanLine(after, [{ s: r.san }]))}): Stockfish is looking…</p>`;
    if (j.status !== 'done' || !j.value?.pv?.length) return '';
    const nar = narrateLine(r.fen, j.value.pv, { replay: ctx.replay, info, score: j.value.score, side: p.mover, prev: { fen: after, u: take.u } });
    if (!nar) return '';
    return `<p class="rv-line-title">If ${them} takes the ${PIECE[s.piece]} with ${esc(sanLine(after, [{ s: r.san }]))}:</p>${lineHtml(nar)}`;
  }

  function bookHtml(res, p) {
    const fen = res.positions[p.i];
    const list = (res.book?.moves(fen) || []).filter((x) => x.n >= 2).sort((a, b) => b.n - a.n);
    if (!list.length) return '';
    const total = list.reduce((a, x) => a + x.n, 0);
    const top = list.slice(0, 4).map((x) => {
      const san = ctx.replay(fen, [x.u])[0]?.s;
      return san ? `${x.u === p.u ? '<b>' : ''}${esc(san)}${x.u === p.u ? '</b>' : ''} ${Math.round((x.n / total) * 100)}%` : null;
    }).filter(Boolean);
    const here = list.find((x) => x.u === p.u);
    return `<p class="rv-book">In the masters' games here: ${top.join(' · ')}${here ? '' : ` (${esc(p.san)} isn't among them)`}.</p>`;
  }

  function deepHtml(res, p) {
    const fen = res.positions[p.i];
    const head = `<details class="rv-deep"${R.deepOpen ? ' open' : ''}><summary data-fold="deep">Stockfish's top lines before ${esc(moveLabel(res, p.i))}</summary>`;
    if (!R.deepOpen) return head + '</details>';
    if (info(fen).legal.length < 2) return head + '<p class="muted small">Only one legal move here.</p></details>';
    const j = job(`deep|${fen}`, async () => linesOf(fen, { nodes: Math.max(300000, res.nodes || 400000), multipv: 3 }));
    if (j.status === 'running') return head + '<p class="muted small">Stockfish is looking at the three best moves…</p></details>';
    if (j.status !== 'done') return head + '<p class="muted small">Stockfish couldn\'t finish that look.</p></details>';
    const prev = p.i > 0 ? { fen: res.positions[p.i - 1], u: res.per[p.i - 1].u } : null;
    const nars = j.value.map((l) => narrateLine(fen, l.pv, { replay: ctx.replay, info, score: l.score, side: p.mover, prev }));
    const rows = j.value.map((l, n) => {
      const nar = nars[n];
      if (!nar) return '';
      const played = l.pv[0] === p.u ? ' (the move played)' : '';
      return lineHtml(nar, `${['Best', 'Second best', 'Third best'][n] || 'Next'}: ${esc(sanLine(fen, nar.moves, 1))}${played}`);
    }).join('');
    const playedIn = j.value.some((l) => l.pv[0] === p.u);
    return head + optionsHtml(j.value, nars, p) + rows + (playedIn ? '' : `<p class="muted small">${esc(p.san)}, the move played, isn't among them.</p>`) + '</details>';
  }

  function optionsHtml(lines, nars, p) {
    const t = compareOptions(lines, nars.map((x) => x?.moves?.[0]?.s), p.mover);
    return t ? `<p class="rv-why">${esc(t)}</p>` : '';
  }

  function notesHtml(res, p, x) {
    const list = x.notes.filter((n) => n.w >= 8).slice(0, 5);
    if (!list.length) return '';
    return `<details class="rv-notes"${R.notesOpen ? ' open' : ''}><summary data-fold="notes">The position after ${esc(moveLabel(res, p.i))}</summary><ul>${list.map((n) => `<li>${esc(n.text)}.</li>`).join('')}</ul></details>`;
  }

  function positionalProblem(res, p, x) {
    const mover = colorName(p.mover), them = colorName(p.mover === 'w' ? 'b' : 'w');
    const f = x.reply?.steps?.[0];
    const facts = explainFacts(res, p);
    const bits = [];
    const lead = res.whiteScore[p.i] && res.whiteScore[p.i + 1] ? `${scoreText(p.before, p.mover)} → ${scoreText(p.after, p.mover)}` : '';
    if (facts?.weakens?.length) {
      const sq = facts.weakens;
      const lands = x.reply?.steps?.find((st) => st.side !== p.mover && sq.includes(st.to));
      bits.push(`${p.san} gives up control of ${sq.join(' and ')} for good${lands ? `, and ${them}'s ${PIECE[lands.f?.piece] || 'piece'} settles on ${lands.to} (${lands.label})` : ''}`);
    } else if (facts?.cover) bits.push(`${p.san} loosens the pawns in front of ${mover}'s king`);
    else if (facts?.retreat) bits.push(`${p.san} is too passive`);
    if (f && !bits.some((b) => b.includes(f.label))) {
      const ph = f.f ? factPhrases(f.f, { limit: 2 }) : [];
      bits.push(`${them} answers ${f.label}${ph.length ? `, which ${andList2(ph)}` : ''}`);
    }
    const tail = x.reply?.ev ? `; after that ${x.reply.ev}` : '';
    return `${bits.length ? bits.join('. ') : `${p.san} lets ${them} improve`}${tail}${lead ? ` (${lead})` : ''}.`;
  }

  function explainFacts(res, p) {
    return moveFacts(res.positions[p.i], p.u, res.positions[p.i + 1], info(res.positions[p.i + 1]));
  }

  function sectionsHtml(res, p) {
    const x = explainFor(res, p);
    const kind = p.kind;
    const them = colorName(p.mover === 'w' ? 'b' : 'w');
    const out = [`<p class="rv-does">${esc(x.does)}</p>`];
    const mainLine = x.reply ? lineHtml(x.reply, `What ${them} does next, according to Stockfish`) : '';
    if (ERRORS.has(kind)) {
      const concrete = p.why?.text && p.why.motif !== 'positional';
      if (kind === 'miss') out.push(`<p class="rv-why"><b>The problem:</b> ${explainMove(res, p)}${concrete ? ` ${esc(p.why.text)}` : ''}</p>`);
      else if (concrete) out.push(`<p class="rv-why"><b>The problem:</b> ${esc(p.why.text)}</p>`);
      else out.push(`<p class="rv-why"><b>The problem:</b> ${esc(positionalProblem(res, p, x))}</p>`);
      out.push(`<p class="muted small">${colorName(p.mover)}'s winning chances: ${pct(p.wb)} before the move, ${pct(p.wa)} after it.</p>`);
      out.push(x.reply ? lineHtml(x.reply, `How ${them} makes the most of it`) : '');
      if (x.best && p.best !== p.u) out.push(lineHtml(x.best, `Better was ${esc(p.bestSan || x.best.moves[0].s)}`));
    } else if (kind === 'brilliant') {
      out.push(`<p class="rv-why">${explainMove(res, p)}</p>`);
      out.push(acceptHtml(res, p));
      out.push(mainLine);
    } else if (kind === 'great') {
      out.push(`<p class="rv-why">${explainMove(res, p)}</p>`);
      if (x.second) out.push(lineHtml(x.second, `Why not ${esc(x.second.moves[0].s)}?`));
      out.push(mainLine);
    } else if (kind === 'tricky') {
      out.push(`<p class="rv-why">${explainMove(res, p)}</p>`);
      if (x.reply2) out.push(lineHtml(x.reply2, `The trap: if ${them} plays ${esc(x.reply2.moves[0].s)}`));
      if (x.reply) out.push(lineHtml(x.reply, `The only good answer: ${esc(x.reply.moves[0].s)}`));
      if (x.best && p.best !== p.u) out.push(lineHtml(x.best, `Stockfish's choice was ${esc(p.bestSan || x.best.moves[0].s)}`));
    } else if (kind === 'book') {
      out.push(`<p class="rv-why">${explainMove(res, p)}</p>`, bookHtml(res, p), mainLine);
    } else if (kind === 'forced') {
      out.push(`<p class="rv-why">${explainMove(res, p)}</p>`, mainLine);
    } else {
      out.push(mainLine);
      if (kind !== 'best' && x.best && p.best !== p.u) out.push(lineHtml(x.best, `Stockfish's choice was ${esc(p.bestSan || x.best.moves[0].s)}`));
    }
    out.push(deepHtml(res, p), notesHtml(res, p, x));
    return out.join('');
  }

  function exploreBar() {
    if (!R.explore) return '';
    const L = R.explore;
    return `<div class="rv-explore" role="status"><span>On the board: ${esc(sanLine(L.fen, L.line, L.k + 1))}</span><span class="row"><button data-rv="xprev" aria-label="Back one move">←</button><button data-rv="xnext" aria-label="Forward one move">→</button><button data-rv="unexplore">Back to the game</button></span></div>`;
  }

  function currentHtml(res) {
    if (R.retry) return retryHtml(res);
    if (R.ply === 0) return `<div class="rv-now"><p><strong>Start of the game.</strong> Step through with ← and →, jump between key moves, or click any move.</p></div>`;
    const p = res.per[R.ply - 1];
    const kind = p.kind || 'good';
    const o = res.openings?.[R.ply];
    const opening = o && (kind === 'book' || p.i === res.lastBook) ? '' : o ? `<p class="rv-opening${o.exact ? '' : ' past'}">${esc(openingText(o))}${o.exact ? '' : ` <span class="muted">· out of the named lines since ${esc(moveLabel(res, Math.max(0, o.at - 1)))}</span>`}</p>` : '';
    const mated = info(res.positions[R.ply]).outcome?.kind === 'checkmate';
    const mate = mated ? mateName(res.positions[R.ply]) : null;
    const ev = res.whiteScore[R.ply];
    const clock = p.spent != null ? ` <span class="muted small">· took ${clockText(p.spent)}${p.left != null ? `, ${clockText(p.left)} left` : ''}</span>` : '';
    const canBest = !!(p.best && p.best !== p.u);
    const buttons = [
      `<button data-rv="retry"${ERRORS.has(kind) ? '' : ' disabled'}>Retry</button>`,
      `<button data-rv="best" class="toggle" aria-pressed="${canBest && R.showBest}"${canBest ? '' : ' disabled'}>Best move</button>`,
      '<button data-rv="play">Play from here</button>',
    ].join('');
    const mateLine = mate ? `<p class="rv-mate"><b>${esc(mate.name)}.</b> ${esc(mate.about)}${mate.theme ? ` <button class="linkish" data-rv-theme="${esc(mate.theme)}">Practise this pattern</button>` : ''}</p>` : '';
    return `<div class="rv-now" style="--k:${CLASS_COLOR[kind]}">
      <p class="rv-head">${classIcon(kind, 24)}<span><strong>${esc(moveLabel(res, p.i))}</strong> ${VERB[kind]}</span><span class="rv-ev">${mated ? 'Checkmate' : esc(formatEval(ev))}</span>${clock}</p>
      <div class="row rv-acts">${buttons}</div>
      ${opening}${mateLine}${exploreBar()}${sectionsHtml(res, p)}${threatHtml(res)}</div>`;
  }

  function threatHtml(res) {
    const box = `<label class="rv-threat"><input type="checkbox" data-rv-threat${R.showThreat ? ' checked' : ''}> Show threats</label>`;
    if (!R.showThreat) return box;
    const fen = res.positions[R.ply];
    let t = R.threats.get(fen);
    if (t?.failedAt && Date.now() - t.failedAt > 5000) { R.threats.delete(fen); t = undefined; }
    if (t === undefined) {
      R.threats.set(fen, 'loading');
      threatOf(fen, { info, replay: ctx.replay }).then((x) => { R.threats.set(fen, x || null); if (R.result === res && res.positions[R.ply] === fen) { renderOut(); ctx.render(); } })
        .catch(() => { R.threats.set(fen, { failedAt: Date.now() }); if (R.result === res && res.positions[R.ply] === fen) renderOut(); });
    }
    const line = t?.failedAt ? 'Couldn\'t look for threats here. Step away and back to try again.' : t === 'loading' || t === undefined ? 'Looking for threats…' : t?.significant ? esc(t.text) : 'No real threat right now.';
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

  function isKey(res, p) {
    if (!p) return false;
    if (R.opt.keyFor !== 'both' && R.opt.keyFor !== p.mover) return false;
    return KEY_KINDS.has(p.kind) || p.i === res.lastBook;
  }

  function movesHtml(res) {
    const parts = res.positions[0].split(' ');
    let num = +(parts[5] || 1);
    let turn = parts[1] || 'w';
    let html = '';
    res.per.forEach((p, i) => {
      if (turn === 'w') html += `<span class="n">${num}.</span>`;
      else if (i === 0) html += `<span class="n">${num}.</span><span class="muted">…</span>`;
      const key = isKey(res, p);
      const icon = p.kind && (R.opt.listIcons === 'all' || key) ? classIcon(p.kind, 15) : '<span class="cls-gap"></span>';
      html += `<button data-ply="${i + 1}" class="${i + 1 === R.ply ? 'cur ' : ''}${key && KEY_KINDS.has(p.kind) ? 'key' : ''}" style="--k:${CLASS_COLOR[p.kind] || 'currentColor'}" aria-label="${esc(moveLabel(res, i))}, ${CLASSES[p.kind]?.name || ''}">${icon}<span>${esc(p.san)}</span></button>`;
      if (turn === 'b') num++;
      turn = turn === 'w' ? 'b' : 'w';
    });
    return `<div class="movelist rv-moves" id="rvMoves">${html}</div>`;
  }

  function settingsHtml() {
    const seg = (id, attr, value, opts) => `<div class="seg" id="${id}">${opts.map(([v, label]) => `<button data-${attr}="${v}" aria-pressed="${value === v}">${label}</button>`).join('')}</div>`;
    return `<details class="rv-settings"${R.settingsOpen ? ' open' : ''}><summary data-fold="settings">Review settings</summary>
      <div class="checks">
        <label><input type="checkbox" data-rv-opt="arrows"${R.opt.arrows ? ' checked' : ''}> Arrow for the better move on mistakes</label>
        <label><input type="checkbox" data-rv-opt="badge"${R.opt.badge ? ' checked' : ''}> Each move's icon on the board</label>
      </div>
      <div class="field"><span>Key moves for</span>${seg('rvKeyFor', 'keyfor', R.opt.keyFor, [['both', 'Both sides'], ['w', 'White'], ['b', 'Black']])}</div>
      <div class="field"><span>Icons in the move list</span>${seg('rvListIcons', 'icons', R.opt.listIcons, [['all', 'Every move'], ['key', 'Key moves only']])}</div>
    </details>`;
  }

  function momentsHtml(res) {
    if (!res.moments.length) return '<p class="field-note">No big swings: neither side gave much away.</p>';
    const items = res.moments.map((m) => {
      const p = res.per[m.i];
      const who = colorName(p.mover);
      return `<button data-ply="${p.ply}"><span class="who">${classIcon(p.kind, 16)} ${esc(moveLabel(res, p.i))}${nag(p)}</span><span class="sub">${p.why?.text ? esc(p.why.text) + ' ' : ''}${who}'s ${CLASSES[p.kind]?.name.toLowerCase() || p.tag}: ${pct(p.wb)} → ${pct(p.wa)}${p.bestSan ? ` · best was ${esc(p.bestSan)}` : ''}</span></button>`;
    }).join('');
    return `<div><h3 class="rv-h">Where the game turned</h3><div class="import-list rv-moments">${items}</div></div>`;
  }

  function practiceHtml(res) {
    const side = res.me || R.practiceSide;
    const count = (c) => res.per.filter((p) => p.mover === c && isError(p)).length;
    const pick = res.me ? '' : `<div class="seg" id="rvSide" aria-label="Your side">
      <button data-side="w" aria-pressed="${side === 'w'}">I was White (${count('w')})</button>
      <button data-side="b" aria-pressed="${side === 'b'}">I was Black (${count('b')})</button></div>`;
    const n = side ? count(side) : null;
    const kept = res.collected ? `<p class="field-note">${res.collected} position${res.collected === 1 ? '' : 's'} from this game ${res.collected === 1 ? 'was' : 'were'} added to Train → From your games (a win to convert, or a draw to hold).</p>` : '';
    return `<div class="rv-practice"><h3 class="rv-h">Learn from the mistakes</h3>${kept}
      <p class="field-note">Each mistake, miss and blunder becomes a puzzle in Puzzles → My mistakes: find the move you missed. Puzzles you get right come back less often; ones you miss come back soon.</p>
      ${pick}<div class="row"><button class="primary" data-rv="practice"${side && n ? '' : ' disabled'}>${side ? (n ? `Add ${n} position${n === 1 ? '' : 's'} to My mistakes` : 'No mistakes to practise') : 'Pick your side first'}</button></div></div>`;
  }

  function scrollMoveIntoView() {
    const box = $('rvMoves');
    const cur = box?.querySelector('.cur');
    if (!cur) return;
    const b = box.getBoundingClientRect(), c = cur.getBoundingClientRect();
    if (c.top < b.top || c.bottom > b.bottom) box.scrollTop += c.top - b.top - (b.height - c.height) / 2;
    if (c.left < b.left || c.right > b.right) box.scrollLeft += c.left - b.left - (b.width - c.width) / 2;
  }

  addEventListener('resize', throttle(() => { if (R.result && R.view === 'moves') scrollMoveIntoView(); }, 200));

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
      let text = k === 0 ? 'Start' : `${moveLabel(res, k - 1)}${nag(p)}${p?.kind ? ` · ${CLASSES[p.kind].name}` : ''}`;
      if (el.classList.contains('rv-clock')) text += p?.spent != null ? ` · took ${clockText(p.spent)} · ${clockText(p.left)} left` : '';
      else text += ` · ${formatEval(res.whiteScore[k])} · White ${pct(res.whiteWin[k])}`;
      tip.textContent = text;
      tip.hidden = false;
      const xpx = (k / n) * r.width;
      tip.style.left = `${Math.max(0, Math.min(r.width - tip.offsetWidth, xpx - tip.offsetWidth / 2))}px`;
    });
    el.addEventListener('pointerleave', () => { tip.hidden = true; });
    el.addEventListener('click', (e) => go(plyAt(e), true));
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
    if (R.explore) {
      const L = R.explore, m = L.line[L.k];
      board.mode = 'view';
      board.setLegal(null);
      board.setMarks({});
      board.setFen(m.fen, { lastMove: [m.u.slice(0, 2), m.u.slice(2, 4)], check: info(m.fen).check });
      const nx = L.line[L.k + 1];
      board.setArrows(nx ? [{ from: nx.u.slice(0, 2), to: nx.u.slice(2, 4), cls: 'a-main', opacity: 0.55 }] : []);
      ctx.showNavs();
      ctx.status(`Line: ${sanLine(L.fen, L.line, L.k + 1)}`);
      return;
    }
    const fen = res.positions[R.ply];
    const p = R.ply ? res.per[R.ply - 1] : null;
    board.mode = 'view';
    board.setLegal(null);
    board.setMarks({});
    board.setFen(fen, { lastMove: p ? [p.u.slice(0, 2), p.u.slice(2, 4)] : null, check: info(fen).check });
    const arrows = [];
    if (p && p.best && p.best !== p.u && (R.showBest || (R.opt.arrows && ERRORS.has(p.kind)))) arrows.push({ from: p.best.slice(0, 2), to: p.best.slice(2, 4), cls: 'a-hint' });
    const t = R.showThreat ? R.threats.get(fen) : null;
    if (t && t !== 'loading' && t.significant) arrows.push({ from: t.u.slice(0, 2), to: t.u.slice(2, 4), cls: 'a-threat' });
    board.setArrows(arrows);
    if (p && p.kind && R.opt.badge) board.setBadges([{ sq: p.u.slice(2, 4), icon: iconInner(p.kind) }]);
    ctx.showNavs();
    const mate = info(fen).outcome?.kind === 'checkmate';
    ctx.status(p ? `${moveLabel(res, p.i)}${nag(p)} · ${CLASSES[p.kind]?.name || ''} · ${mate ? 'checkmate' : formatEval(res.whiteScore[R.ply])}` : 'Start of the game');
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
    if (u === p.best) { R.fixed.set(p.i, 100); return solved(t, sq, `Yes: ${esc(r.san)} is Stockfish's choice.`); }
    t.msg = 'Checking that move…';
    t.cls = 'muted';
    renderOut(); ctx.render();
    try {
      const c = await compareMove({ after: r.fen, overAfter: info(r.fen).outcome, best: p.before, nodes: Math.min(400000, DEPTHS[R.depth].nodes) });
      if (R.retry !== t) return;
      if (c.drop < 0.06) {
        R.fixed.set(p.i, Math.max(p.acc, moveAccuracy(p.wb, winPercent(c.score))));
        return solved(t, sq, `Good: ${esc(r.san)} is about as strong as the best move (${esc(p.bestSan)}).`);
      }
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
    t.msg = msg + (R.fixed.size ? ' Your accuracy in the report now counts this move.' : '');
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

  function go(ply, toMoves = false) {
    if (!R.result) return;
    R.retry = null;
    R.showBest = false;
    R.explore = null;
    if (toMoves) R.view = 'moves';
    R.ply = Math.max(0, Math.min(R.result.per.length, ply));
    renderOut();
    ctx.render();
  }

  function nav(where) {
    if (!R.result || R.retry) return false;
    if (where === 'prevkey' || where === 'nextkey') { stepKey(where === 'nextkey' ? 1 : -1); return true; }
    if (R.explore) {
      const L = R.explore;
      const k = { first: -1, prev: L.k - 1, next: L.k + 1, last: L.line.length - 1 }[where];
      if (k < 0) R.explore = null;
      else L.k = Math.min(k, L.line.length - 1);
      renderOut(); ctx.render();
      return true;
    }
    const n = R.result.per.length;
    go({ first: 0, prev: R.ply - 1, next: R.ply + 1, last: n }[where], true);
    return true;
  }

  function stepKey(dir) {
    const res = R.result;
    const n = res.per.length;
    for (let k = R.ply + dir; k >= 1 && k <= n; k += dir) {
      if (!isKey(res, res.per[k - 1])) continue;
      R.explore = null;
      if (R.view !== 'moves') R.view = 'moves';
      return go(k, true);
    }
    ctx.toast(dir > 0 ? 'No more key moves after this one' : 'No key moves before this one');
  }

  function jumpTo(kind, side) {
    const res = R.result;
    const list = res.per.filter((p) => p.kind === kind && p.mover === side);
    if (!list.length) return;
    const next = list.find((p) => p.ply > R.ply && R.view === 'moves') || list[0];
    go(next.ply, true);
  }

  function onClick(e) {
    const tick = e.target.closest('[data-rv-threat]');
    if (tick) { R.showThreat = tick.checked; ctx.store.set('reviewThreats', R.showThreat); renderOut(); ctx.render(); return; }
    const optBox = e.target.closest('[data-rv-opt]');
    if (optBox) { R.opt[optBox.dataset.rvOpt] = optBox.checked; saveOpts(); renderOut(); ctx.render(); return; }
    const keyFor = e.target.closest('#rvKeyFor [data-keyfor]');
    if (keyFor) { R.opt.keyFor = keyFor.dataset.keyfor; saveOpts(); renderOut(); return; }
    const icons = e.target.closest('#rvListIcons [data-icons]');
    if (icons) { R.opt.listIcons = icons.dataset.icons; saveOpts(); renderOut(); return; }
    const xl = e.target.closest('[data-xl]');
    if (xl && R.result) {
      const [id, k] = xl.dataset.xl.split(':').map(Number);
      const nar = R.lineReg[id];
      if (nar) { R.explore = { line: nar.moves, fen: nar.steps[0].before, k }; renderOut(); ctx.render(); }
      return;
    }
    const view = e.target.closest('#rvView [data-view]');
    if (view && R.result) { R.view = view.dataset.view; R.retry = null; renderOut(); ctx.render(); return; }
    const jump = e.target.closest('[data-rv-jump]');
    if (jump && R.result) { const [kind, side] = jump.dataset.rvJump.split('|'); jumpTo(kind, side); return; }
    const ply = e.target.closest('[data-ply]');
    if (ply && R.result) { go(+ply.dataset.ply, true); return; }
    const side = e.target.closest('#rvSide [data-side]');
    if (side) { R.practiceSide = side.dataset.side; renderOut(); return; }
    if (e.target.closest('[data-goto-setup-moves]')) { ctx.gotoSetupMoves(); return; }
    if (e.target.closest('[data-rv-import]')) { ctx.importLink($('reviewPasteText').value); return; }
    const theme = e.target.closest('[data-rv-theme]');
    if (theme) { ctx.practiseTheme(theme.dataset.rvTheme); return; }
    const b = e.target.closest('[data-rv]');
    if (!b) return;
    const act = b.dataset.rv;
    if (act === 'rerun') { R.pickedAt = Date.now(); run(); return; }
    if (!R.result) return;
    const res = R.result;
    if (act === 'unexplore') { R.explore = null; renderOut(); ctx.render(); return; }
    if (act === 'xprev' || act === 'xnext') { nav(act === 'xprev' ? 'prev' : 'next'); return; }
    if (act === 'start') {
      R.view = 'moves';
      go(res.lastBook != null ? res.lastBook + 1 : 0, true);
    } else if (act === 'copy') {
      ctx.copyMoves(res.game.start, res.game.moves.map((m) => m.s));
    } else if (act === 'nextkey') stepKey(1);
    else if (act === 'prevkey') stepKey(-1);
    else if (act === 'best') {
      R.showBest = !R.showBest;
      renderOut(); ctx.render();
    } else if (act === 'retry') {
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
      const mySide = res.me || R.practiceSide;
      if (!mySide) return;
      const p = res.players;
      const title = `${p.w.name} – ${p.b.name}`;
      const cards = res.per.filter((x) => x.mover === mySide && isError(x) && x.best).map((x) => {
        const good = [x.best];
        if (x.second?.u && chances(x.before) - chances(x.second.score) < 0.05) good.push(x.second.u);
        return {
          fen: res.positions[x.i], playedUci: x.u, played: x.san, best: x.best, bestSan: x.bestSan, good,
          bestScore: x.before, loss: x.wb - x.wa, tag: x.tag === 'miss' ? 'mistake' : x.tag, game: res.game.meta?.url || null, title,
          move: moveLabel(res, x.i), side: mySide, last: x.i > 0 ? res.per[x.i - 1].u : null,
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

  function onShow() {
    const n = newest();
    if (n && n.at > R.pickedAt) R.src = n.src;
    describeSource();
    if (!R.run) $('reviewOut').innerHTML = '';
    else renderOut();
  }

  function bind() {
    $('reviewSrc').addEventListener('click', (e) => {
      const b = e.target.closest('[data-src]');
      if (!b || b.disabled) return;
      R.src = b.dataset.src;
      R.pickedAt = Date.now();
      describeSource();
      renderOut();
      ctx.render();
      if (R.src === 'paste') $('reviewPasteText').focus();
    });
    $('reviewDepth').addEventListener('click', (e) => {
      const b = e.target.closest('[data-depth]');
      if (!b) return;
      R.depth = b.dataset.depth;
      ctx.store.set('reviewDepth', R.depth);
      ctx.setSeg('reviewDepth', 'depth', R.depth);
      describeSource();
    });
    ctx.setSeg('reviewDepth', 'depth', R.depth);
    $('reviewRun').addEventListener('click', () => { R.pickedAt = Math.max(R.pickedAt, Date.now()); run(); });
    $('reviewStop').addEventListener('click', () => { stop(); renderOut(); });
    $('reviewOut').addEventListener('click', onClick);
    $('reviewOut').addEventListener('toggle', (e) => {
      if (e.target.matches?.('.rv-settings')) R.settingsOpen = e.target.open;
      if (e.target.matches?.('.rv-deep') && R.deepOpen !== e.target.open) { R.deepOpen = e.target.open; ctx.store.set('reviewDeep', R.deepOpen); if (R.deepOpen) renderOut(); }
      if (e.target.matches?.('.rv-notes')) { R.notesOpen = e.target.open; ctx.store.set('reviewNotes', R.notesOpen); }
    }, true);
    $('reviewWhat').addEventListener('click', onClick);
    $('reviewPasteNote').addEventListener('click', onClick);
    let t = null;
    $('reviewPasteText').addEventListener('input', () => { clearTimeout(t); t = setTimeout(readPaste, 250); });
    $('reviewPasteText').addEventListener('paste', () => { clearTimeout(t); t = setTimeout(readPaste, 0); });
    $('reviewPasteClear').addEventListener('click', () => { $('reviewPasteText').value = ''; readPaste(); $('reviewPasteText').focus(); });
    $('reviewPasteClip').addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        $('reviewPasteText').value = text;
        readPaste();
      } catch {
        const note = $('reviewPasteNote');
        note.className = 'field-note warn';
        note.textContent = 'This browser didn\'t let the page read the clipboard. Click in the box and paste with Ctrl+V (⌘V on a Mac).';
        $('reviewPasteText').focus();
      }
    });
  }

  function reviewNow(src, { depth = null, view = null } = {}) {
    R.src = src;
    R.wantView = view;
    R.pickedAt = Date.now();
    if (depth && DEPTHS[depth]) { R.depth = depth; ctx.setSeg('reviewDepth', 'depth', depth); }
    describeSource();
    run({ again: false });
  }

  function preload(start, moves, evals, depth) {
    const nodes = DEPTHS[depth]?.nodes;
    if (!nodes || !evals) return;
    const positions = [start, ...moves.map((m) => m.fen)];
    positions.forEach((f, i) => { if (evals[i]) R.cache.set(fenKey(f) + '|' + nodes, evals[i]); });
  }

  return { bind, onShow, renderBoard, nav, currentEval, reviewNow, preload, stop, state: R };
}

function throttle(fn, ms) {
  let t = null;
  return () => {
    if (t) return;
    t = setTimeout(() => { t = null; fn(); }, ms);
  };
}
