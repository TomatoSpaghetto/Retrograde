import { linesOf } from './judge.js';
import { threatOf } from './threats.js';
import { classifyMove, sacrifice, see, ERRORS, CLASSES } from './classify.js';
import { winPercent } from './accuracy.js';
import { describeMove, narrateLine, positionNotes, sanLine, scoreText, moveLabel, evalWords, compareOptions } from './explain.js';
import { explainSlip } from './motifs.js';
import { classIcon, CLASS_COLOR } from './class-icons.js';
import { mapOf, targetsOf, colorName, other, sideOf } from './chess-util.js';
import { openingAt } from './opening-names.js';

const flip = (sc) => (sc.mate != null ? { mate: -sc.mate } : { cp: -(sc.cp ?? 0) });
const ep = (sc) => winPercent(sc) / 100;
const keyOf = (fen) => fen.split(' ').slice(0, 4).join(' ');
const VERB = {
  brilliant: 'is brilliant', great: 'is a great move', tricky: 'is tricky', best: 'is the best move', excellent: 'is excellent',
  good: 'is good', book: 'is a book move', forced: 'was forced', inaccuracy: 'is an inaccuracy', mistake: 'is a mistake',
  miss: 'is a miss', blunder: 'is a blunder',
};

export function createCoach(ctx) {
  const { esc, info, replay } = ctx;
  const C = { lines: new Map(), threats: new Map(), linesDone: new Map(), threatsDone: new Map(), verdict: null, them: null, reveal: null, nudge: null, peek: null, reg: [], gen: 0 };

  function reset() {
    C.gen++;
    C.verdict = null;
    C.them = null;
    C.reveal = null;
    C.nudge = null;
    C.peek = null;
  }

  function linesAt(fen) {
    const k = keyOf(fen);
    if (!C.lines.has(k)) {
      const inf = info(fen);
      let p;
      if (inf.outcome) p = Promise.resolve([{ score: inf.outcome.kind === 'checkmate' ? { mate: -1 } : { cp: 0 }, pv: [] }]);
      else p = linesOf(fen, { nodes: ctx.nodes(), multipv: Math.min(3, inf.legal.length) }).catch(() => null);
      const held = p.then((v) => {
        if (v?.length) C.linesDone.set(k, v);
        else if (C.lines.get(k) === held) C.lines.delete(k);
        return v;
      });
      C.lines.set(k, held);
      if (C.lines.size > 400) { const old = C.lines.keys().next().value; C.lines.delete(old); C.linesDone.delete(old); }
    }
    return C.lines.get(k);
  }

  function threatAt(fen) {
    const k = keyOf(fen);
    if (!C.threats.has(k)) {
      const held = threatOf(fen, { info, replay }).then((v) => { C.threatsDone.set(k, v); return v; }, () => {
        if (C.threats.get(k) === held) C.threats.delete(k);
        return null;
      });
      C.threats.set(k, held);
      if (C.threats.size > 400) { const old = C.threats.keys().next().value; C.threats.delete(old); C.threatsDone.delete(old); }
    }
    return C.threats.get(k);
  }

  const nar = (from, l, side, prev) => (l?.pv?.length ? narrateLine(from, l.pv, { replay, info, score: l.score, side, prev }) : null);

  async function classify(fen, u, { prev = null, book = null, names = null, prevLoss = 0 } = {}) {
    const before = await linesAt(fen);
    if (!before?.length) throw new Error('no lines');
    const r = ctx.apply(fen, u);
    if (!r.ok) throw new Error('illegal');
    const after = await linesAt(r.fen);
    if (!after?.length) throw new Error('no lines');
    const mover = sideOf(fen), them = other(mover);
    const best = before[0], second = before[1] || null;
    const afterScore = flip(after[0].score);
    const epBefore = ep(best.score), epAfter = ep(afterScore);
    const isBook = !!book?.moves(fen).find((x) => x.u === u && x.n >= 2) || !!(names && openingAt(names, r.fen));
    const recapture = !!prev?.captured && prev.u.slice(2, 4) === u.slice(2, 4);
    const sac = sacrifice(fen, u, r.fen, info(r.fen).legal.map((m) => m.u));
    const inputs = {
      u, best: best.pv[0] || u, mates: /#$/.test(r.san || ''), epBefore, epAfter, epSecond: second ? ep(second.score) : null, legal: info(fen).legal.length, book: isBook,
      recapture, prevLoss, sac, oppBest: after?.[0] ? ep(after[0].score) : null, oppSecond: after?.[1] ? ep(after[1].score) : null,
      threat: /\+$/.test(r.san) || targetsOf(mapOf(r.fen), u.slice(2, 4)).length > 0,
      freeGain: /x/.test(r.san) ? see(mapOf(fen), u.slice(2, 4), mover) : 0, inCheck: !!info(fen).check,
    };
    const kind = classifyMove(inputs);
    const pv = prev ? { fen: prev.fen, u: prev.u } : null;
    const out = {
      fen, u, san: r.san, after: r.fen, mover, kind, inputs, sac, drop: Math.max(0, epBefore - epAfter),
      scoreBefore: best.score, scoreAfter: afterScore, does: describeMove(fen, { u, s: r.san, fen: r.fen }, info).text,
      reply: after?.[0] ? nar(r.fen, after[0], them, { fen, u }) : null,
      reply2: after?.[1] ? nar(r.fen, after[1], them, { fen, u }) : null,
      best: best.pv[0] && best.pv[0] !== u ? nar(fen, best, mover, pv) : null,
      second: second && (kind === 'great' || kind === 'brilliant') ? nar(fen, second, mover, pv) : null,
      bestSan: best.pv[0] && best.pv[0] !== u ? replay(fen, [best.pv[0]])[0]?.s : null,
      why: null,
    };
    if (ERRORS.has(kind)) out.why = explainSlip({ fen, move: u, san: r.san, mover, before: best.score, after: afterScore, best: best.pv, reply: after?.[0]?.pv || [], replay });
    return out;
  }

  async function opponentMoved(fen, u, after, opts = {}) {
    const gen = C.gen;
    const r = replay(fen, [u])[0];
    if (!r) return;
    C.them = { fen, u, san: r.s, after, text: describeMove(fen, { u, s: r.s, fen: after }, info).text, verdict: null, threat: null, loading: true };
    ctx.changed();
    try {
      const v = await classify(fen, u, opts);
      if (gen !== C.gen || C.them?.after !== after) return;
      C.them.verdict = v;
    } catch {}
    const t = await threatAt(after);
    if (gen !== C.gen || C.them?.after !== after) return;
    C.them.threat = t?.significant ? t : null;
    C.them.loading = false;
    ctx.changed();
  }

  async function prepare(fen) {
    const gen = C.gen;
    const k = keyOf(fen);
    if (C.linesDone.has(k) && C.threatsDone.has(k)) return;
    await linesAt(fen);
    if (gen === C.gen) ctx.changed();
    await threatAt(fen);
    if (gen === C.gen) ctx.changed();
  }

  function peekStart(nar, k) {
    C.peek = { line: nar.moves, fen: nar.steps[0].before, k };
    ctx.changed();
  }

  function peekNav(where) {
    if (!C.peek) return false;
    const k = { first: -1, prev: C.peek.k - 1, next: C.peek.k + 1, last: C.peek.line.length - 1 }[where];
    if (k < 0) C.peek = null;
    else C.peek.k = Math.min(k, C.peek.line.length - 1);
    ctx.changed();
    return true;
  }

  function lineHtml(nar, title = '') {
    if (!nar) return '';
    const id = C.reg.push(nar) - 1;
    const fen = nar.steps[0].before;
    const parts = fen.split(' ');
    let ply = parts[1] === 'b' ? 1 : 0;
    const base = +(parts[5] || 1) || 1;
    const chips = nar.moves.map((m, k) => {
      const num = base + Math.floor(ply / 2);
      const label = ply % 2 === 0 ? `${num}. ${m.s}` : k === 0 ? `${num}… ${m.s}` : m.s;
      ply++;
      const on = C.peek?.line === nar.moves && C.peek.k === k;
      return `<button class="rv-chip${on ? ' on' : ''}" data-cl="${id}:${k}" aria-label="Show the position after ${esc(label)}">${esc(label)}</button>`;
    }).join('');
    const ev = nar.score ? `<span class="rv-line-ev">${esc(scoreText(nar.score, nar.side))}</span>` : '';
    return `<div class="rv-line">${title ? `<p class="rv-line-title">${title}</p>` : ''}<div class="rv-chips">${ev}${chips}</div><p class="rv-line-text">${esc(nar.text)}</p></div>`;
  }

  function verdictLines(v) {
    const kind = v.kind;
    const them = colorName(other(v.mover));
    const next = lineHtml(v.reply, `What ${them} does next, according to Stockfish`);
    if (ERRORS.has(kind)) return lineHtml(v.reply, `How ${them} makes the most of it`) + (v.best ? lineHtml(v.best, `Better was ${esc(v.bestSan || v.best.moves[0].s)}`) : '');
    if (kind === 'great') return (v.second ? lineHtml(v.second, `Why not ${esc(v.second.moves[0].s)}?`) : '') + next;
    if (kind === 'tricky') return (v.reply2 ? lineHtml(v.reply2, `The trap: if ${them} plays ${esc(v.reply2.moves[0].s)}`) : '') + lineHtml(v.reply, `${them}'s only good answer`);
    if (kind === 'brilliant') return next;
    return next + (kind !== 'best' && kind !== 'book' && v.best ? lineHtml(v.best, `Stockfish's choice was ${esc(v.bestSan || v.best.moves[0].s)}`) : '');
  }

  function verdictHtml(v, { title = null, details = true } = {}) {
    const kind = v.kind;
    const mover = colorName(v.mover), them = colorName(other(v.mover));
    const head = `<p class="co-head">${classIcon(kind, 22)}<span><b>${esc(moveLabel(v.fen, v.san))}</b> ${VERB[kind]}</span><span class="rv-ev">${esc(scoreText(v.scoreAfter, v.mover))}</span></p>`;
    const parts = [title ? `<p class="co-title">${title}</p>` : '', head, `<p>${esc(v.does)}</p>`];
    const x = v.inputs;
    if (ERRORS.has(kind)) {
      if (v.why?.text && v.why.motif !== 'positional') parts.push(`<p><b>The problem:</b> ${esc(v.why.text)}</p>`);
      else if (v.reply?.steps?.[0]) parts.push(`<p><b>The problem:</b> ${esc(them)} answers ${esc(v.reply.steps[0].label)}, and ${esc(v.reply.ev || 'gets the better game')}.</p>`);
      parts.push(`<p class="muted small">${mover}'s winning chances: ${Math.round(x.epBefore * 100)}% before, ${Math.round(x.epAfter * 100)}% after.</p>`);
    } else if (kind === 'brilliant') {
      parts.push(`<p>${esc(mover)} offers the ${esc(v.sac ? ({ n: 'knight', b: 'bishop', r: 'rook', q: 'queen' })[v.sac.piece] || 'piece' : 'material')}, and it holds up.</p>`);
    } else if (kind === 'great' && v.second) {
      parts.push(`<p>The only move that keeps ${esc(mover)}'s position: the next best, ${esc(v.second.moves[0].s)}, is much worse.</p>`);
    }
    if (details) parts.push(verdictLines(v));
    return `<div class="co-sec" style="--k:${CLASS_COLOR[kind]}">${parts.join('')}</div>`;
  }

  const direct = (t) => !!t?.significant && / threatens /.test(t.text || '');

  function tipsHtml(fen, me, lines, threat, shown) {
    const tips = [];
    if (threat?.significant && !shown) tips.push(`<li${direct(threat) ? ' class="bad"' : ''}>${esc(threat.text)}</li>`);
    const notes = positionNotes(fen);
    const aimed = threat?.significant ? threat.u.slice(2, 4) : null;
    for (const n of notes) {
      if (!/hanging|can be won/.test(n.text)) continue;
      if (n.side === me && aimed && n.text.includes(` on ${aimed} `)) continue;
      tips.push(`<li class="${n.side === me ? 'bad' : 'good'}">${esc(n.text)}${n.side === me ? '' : ': can you take it?'}.</li>`);
    }
    const top = lines?.[0];
    if (top?.pv?.length) {
      const line = narrateLine(fen, top.pv, { replay, info, score: top.score, side: me });
      if (top.score.mate != null && top.score.mate > 0) tips.push(`<li class="good">There's a forced mate here${top.score.mate <= 5 ? ` in ${top.score.mate}` : ''}. Look for checks.</li>`);
      else if (line && line.net >= 2) tips.push(`<li class="good">There's a way to win material here. Look at what your pieces can attack.</li>`);
      else if (lines[1] && ep(top.score) - ep(lines[1].score) >= 0.2) tips.push('<li>Only one move keeps your position together here: take your time.</li>');
    }
    for (const n of notes.filter((x) => !/hanging|can be won/.test(x.text) && x.w >= 15 && (x.side === me ? !/minor pieces at home/.test(x.text) || +(fen.split(' ')[5] || 1) >= 6 : /king|passed/.test(x.text))).slice(0, 2)) {
      tips.push(`<li${n.side && n.side !== me && /king/.test(n.text) ? ' class="good"' : ''}>${esc(n.text)}.</li>`);
    }
    if (tips.length) return `<ul class="co-tips">${tips.slice(0, 5).join('')}</ul>`;
    if (threat?.significant && shown) return `<p class="muted small">${direct(threat) ? 'Deal with that threat; apart from it, nothing is hanging.' : 'No direct threats and nothing hanging: think about their idea, and your own plan.'}</p>`;
    return '<p class="muted small">Nothing urgent: no hanging pieces and no threats.</p>';
  }

  function html(state) {
    C.reg = [];
    const parts = [];
    if (C.peek) parts.push(`<div class="rv-explore" role="status"><span>On the board: ${esc(sanLine(C.peek.fen, C.peek.line, C.peek.k + 1))}</span><span class="row"><button data-coach="pprev" aria-label="Back one move">←</button><button data-coach="pnext" aria-label="Forward one move">→</button><button data-coach="unpeek">Back to the game</button></span></div>`);
    if (state.pending?.state === 'checking') return parts.join('') + `<p class="muted">Coach: looking at ${esc(state.pending.san)}…</p>`;
    if (state.pending?.state === 'warn') {
      const v = state.pending.v;
      parts.push(`<p class="co-warn"><b>Are you sure about ${esc(v.san)}?</b> It looks like ${({ inaccuracy: 'an inaccuracy', mistake: 'a mistake', miss: 'a miss', blunder: 'a blunder' })[v.kind]}.</p>`);
      parts.push(verdictHtml(v));
      parts.push('<div class="row"><button data-coach="back" class="primary">Take it back</button><button data-coach="play">Play it anyway</button></div>');
      return parts.join('');
    }
    if (C.verdict && state.fen !== C.verdict.fen) {
      const open = ERRORS.has(C.verdict.kind);
      parts.push(verdictHtml(C.verdict, { title: 'Your last move', details: open }));
      if (!open && (C.verdict.reply || C.verdict.best || C.verdict.second)) {
        parts.push(`<details class="rv-deep co-more"${C.moreOpen ? ' open' : ''}><summary>The lines behind it</summary>${verdictLines(C.verdict)}</details>`);
      }
    }
    if (C.them && C.them.after === state.fen) {
      const t = C.them;
      const v = t.verdict;
      const bad = v && ERRORS.has(v.kind);
      const head = `<p class="co-head">${v ? classIcon(v.kind, 22) : ''}<span><b>${esc(moveLabel(t.fen, t.san))}</b>${v ? ` ${VERB[v.kind]}` : ''}</span></p>`;
      const lines = [head, `<p>${esc(t.text)}</p>`];
      if (bad) {
        const big = v.kind !== 'inaccuracy';
        lines.push(`<p class="good"><b>${big ? 'That was a slip.' : 'Not their best.'}</b> ${v.best ? `Their best was ${esc(moveLabel(v.fen, v.bestSan || v.best.moves[0].s))}. ` : ''}${v.why?.text && v.why.motif !== 'positional' ? `${esc(v.why.text)} ` : ''}Now ${esc(evalWords(flip(v.scoreAfter), other(v.mover)))}${big ? ': look for a way to make it count' : ''}.</p>`);
      }
      if (t.threat) lines.push(direct(t.threat) ? `<p class="bad"><b>Watch out:</b> ${esc(t.threat.text)}</p>` : `<p><b>Their idea:</b> ${esc(t.threat.text)}</p>`);
      else if (t.loading) lines.push('<p class="muted small">Looking at what it threatens…</p>');
      parts.push(`<div class="co-sec co-them"><p class="co-title">${colorName(other(state.me))}'s move</p>${lines.join('')}</div>`);
    }
    if (state.myTurn) {
      const k = keyOf(state.fen);
      const ready = C.linesDone.has(k), lines = C.linesDone.get(k);
      const threat = C.threatsDone.get(k);
      const now = [`<p class="co-title">${state.both ? `${colorName(state.me)} to move` : 'Your move'}</p>`];
      const shown = !!(C.them && C.them.after === state.fen && C.them.threat);
      now.push(ready ? tipsHtml(state.fen, state.me, lines, threat, shown) : '<p class="muted small">The coach is looking at the position…</p>');
      if (C.reveal === state.fen && ready && lines?.length) {
        const shownLines = lines.filter((l) => l.pv?.length);
        const sum = compareOptions(shownLines, shownLines.map((l) => replay(state.fen, [l.pv[0]])[0]?.s), state.me);
        if (sum) now.push(`<p class="rv-why">${esc(sum)}</p>`);
        now.push(...shownLines.map((l, n) => lineHtml(nar(state.fen, l, state.me, state.prev), `${['Best', 'Second best', 'Third best'][n]}: ${esc(sanLine(state.fen, replay(state.fen, [l.pv[0]]), 1))}`)));
      }
      if (ready && lines?.[0]?.pv?.length) now.push(`<div class="row"><button data-coach="nudge"${C.nudge === state.fen ? ' aria-pressed="true"' : ''}>Which piece?</button><button data-coach="reveal">${C.reveal === state.fen ? 'Hide the lines' : 'Show the best lines'}</button></div>`);
      parts.push(`<div class="co-sec co-now">${now.join('')}</div>`);
    }
    return parts.join('') || '<p class="muted small">Coach: make a move and I\'ll tell you what it does.</p>';
  }

  function lineById(id) { return C.reg[id] || null; }

  function bestMove(fen) {
    const l = C.linesDone.get(keyOf(fen));
    return l?.[0]?.pv?.[0] || null;
  }

  return { C, reset, classify, opponentMoved, prepare, html, peekStart, peekNav, lineById, bestMove, keyOf };
}

export { ERRORS, CLASSES };
