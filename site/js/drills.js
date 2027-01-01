import { lichessPuzzles, puzzleState } from './puzzles.js';
import { lineOf, linesOf, compareMove, chances } from './judge.js';
import { threatOf } from './threats.js';
import { nullMoveFen, sideOf, other, colorName } from './chess-util.js';
import { lineSans } from './motifs.js';
import { logActivity } from './plan.js';
import { winPercent } from './accuracy.js';
import { formatEval } from './engine.js';

export const DRILLS = [
  { id: 'blunder', title: 'Blunder check', about: 'Two normal-looking moves; one of them loses. Pick the safe one before you play it.' },
  { id: 'threat', title: 'What\'s the threat?', about: 'Your opponent has just moved. Show what they threaten, then see the best defence.' },
  { id: 'mistake', title: 'Find the mistake', about: 'Step through a game\'s last moves before it was lost, and point at the move that lost it.' },
  { id: 'rank', title: 'Rank the moves', about: 'Four candidate moves: put them in order, best first. Scored against Stockfish.' },
  { id: 'blind', title: 'Blindfold tactics', about: 'See the position a few moves ago and the moves since, in words; find the tactic without seeing it.' },
  { id: 'guess', title: 'Guess the move', about: 'Play through a master game as one side; each guess is scored against the master and Stockfish.' },
  { id: 'vision', title: 'Board vision', about: 'Find squares by name, name them by sight, and plan knight routes: the board at your fingertips.' },
  { id: 'retro', title: 'Retro puzzles', about: 'Find a game that reaches the position from the start in exactly the number of moves given.' },
];

const MASTERS = 'https://explorer.lichess.org/masters';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [a[i], a[k]] = [a[k], a[i]]; } return a; };
const FILES = 'abcdefgh';

export function createDrills(ctx) {
  const { esc, board, info } = ctx;
  const D = { kind: null, box: null, item: null, queue: [], loading: false, error: null, score: { done: 0, right: 0, points: 0 }, view: null, gen: 0, opts: ctx.store.get('drillOpts', { blind: 4, vision: 'find' }) };

  const rating = () => Math.round(puzzleState().rating.r);
  const saveOpts = () => ctx.store.set('drillOpts', D.opts);

  async function puzzle(filter = () => true) {
    for (let tries = 0; tries < 4; tries++) {
      if (!D.queue.length) {
        const batch = await lichessPuzzles({ rating: rating(), parse: ctx.parseMoves });
        D.queue.push(...batch);
      }
      while (D.queue.length) {
        const p = D.queue.shift();
        if (filter(p)) return p;
      }
    }
    throw new Error('No suitable puzzles came back. Try again.');
  }

  function render() {
    if (!D.box || !D.kind) return;
    const d = DRILLS.find((x) => x.id === D.kind);
    const sc = D.score;
    const tally = D.kind === 'guess' ? `${sc.points} points` : sc.done ? `${sc.right} of ${sc.done}` : '';
    let body = '';
    if (D.error) body = `<p class="msg bad">${esc(D.error)}</p><div class="row"><button data-dr="next" class="primary">Try again</button></div>`;
    else if (D.loading) body = `<p class="muted">${esc(D.loading === true ? 'Getting the next position…' : D.loading)}</p>`;
    else body = BODY[D.kind]?.() || '';
    D.box.innerHTML = `<div class="ls-head"><button data-ls="list">← Train</button><h3>${esc(d.title)}</h3>${tally ? `<span class="tag">${esc(tally)}</span>` : ''}</div>
      <p class="field-note">${esc(d.about)}</p>${body}`;
  }

  function setView(v) { D.view = v; ctx.render(); }

  function renderBoard() {
    const v = D.view;
    board.setBadges([]);
    if (!v) {
      board.mode = 'view';
      board.setLegal(null);
      board.setMarks({});
      board.setArrows([]);
      board.setFen(ctx.startFen, {});
      ctx.status(DRILLS.find((x) => x.id === D.kind)?.title || 'Drills');
      return;
    }
    const inf = info(v.fen);
    board.mode = v.legal ? 'play' : 'view';
    board.setMarks(v.marks || {});
    board.setFen(v.fen, { lastMove: v.last || null, check: inf.ok ? inf.check : null, animate: v.animate !== false });
    board.setArrows(v.arrows || []);
    board.setBadges(v.badges || []);
    board.setLegal(v.legal || null);
    ctx.status(v.status || '');
  }

  async function animate(moves, gen, ms = 750) {
    for (const m of moves) {
      await sleep(ms);
      if (gen !== D.gen) return false;
      D.view = { ...D.view, fen: m.fen, last: [m.u.slice(0, 2), m.u.slice(2, 4)], legal: null, arrows: [], badges: [] };
      ctx.render();
    }
    return true;
  }

  function scored(right, points = 0) {
    D.score.done++;
    if (right) D.score.right++;
    D.score.points += points;
    logActivity('drills');
  }

  async function next() {
    const gen = ++D.gen;
    D.error = null;
    D.item = null;
    D.loading = true;
    render();
    try {
      await LOAD[D.kind](gen);
      if (gen !== D.gen) return;
      D.loading = false;
    } catch (err) {
      if (gen !== D.gen) return;
      D.loading = false;
      D.error = err?.message || String(err);
    }
    render();
    ctx.render();
  }

  const LOAD = {};
  const BODY = {};
  LOAD.blunder = async (gen) => {
    const p = await puzzle((x) => x.moves.length >= 2);
    const best = await lineOf(p.fen, { nodes: 150000 });
    if (gen !== D.gen) return;
    let safe = best.pv[0];
    if (!safe || safe === p.moves[0]) {
      const lines = await linesOf(p.fen, { nodes: 150000, multipv: 2 });
      if (gen !== D.gen) return;
      safe = lines.find((l) => l.pv[0] !== p.moves[0])?.pv[0];
    }
    if (!safe) throw new Error('No safe move found for this position. Try another.');
    const side = sideOf(p.fen);
    const opts = shuffle([{ u: p.moves[0], bad: true }, { u: safe, bad: false }]).map((o, i) => ({ ...o, label: 'AB'[i], san: ctx.replay(p.fen, [o.u])[0]?.s }));
    D.item = { p, side, opts, answered: null };
    ctx.setOrientation(side === 'w' ? 'white' : 'black');
    setView({ fen: p.fen, arrows: opts.map((o, i) => ({ from: o.u.slice(0, 2), to: o.u.slice(2, 4), cls: i ? 'a-alt2' : 'a-alt' })), badges: opts.map((o) => ({ sq: o.u.slice(2, 4), text: o.label, cls: 'b-label' })), status: `${colorName(side)} to move` });
  };
  BODY.blunder = () => {
    const it = D.item;
    if (!it) return '';
    if (!it.answered) {
      return `<p class="pz-say">You're ${colorName(it.side)}. One of these moves is a blunder. Which one is safe?</p>
        <div class="row">${it.opts.map((o) => `<button data-dr="pick" data-v="${o.label}">${o.label}: ${esc(o.san)}</button>`).join('')}</div>`;
    }
    const bad = it.opts.find((o) => o.bad), good = it.opts.find((o) => !o.bad);
    const line = ctx.replay(ctx.apply(it.p.fen, bad.u).fen, it.p.moves.slice(1, 6));
    return `<p class="pz-say msg ${it.right ? 'good' : 'bad'}">${it.right ? 'Right' : 'Not that one'}: ${esc(good.label)} (${esc(good.san)}) is safe. ${esc(bad.label)} (${esc(bad.san)}) loses to ${esc(lineSans(line, 5))}.</p>
      <div class="row"><button data-dr="next" class="primary">Next</button><button data-dr="lichess">On lichess</button></div>`;
  };
  async function pickBlunder(label) {
    const it = D.item;
    if (!it || it.answered) return;
    const o = it.opts.find((x) => x.label === label);
    it.answered = label;
    it.right = !o.bad;
    scored(it.right);
    render();
    const bad = it.opts.find((x) => x.bad);
    const after = ctx.apply(it.p.fen, bad.u);
    const gen = D.gen;
    setView({ fen: after.fen, last: [bad.u.slice(0, 2), bad.u.slice(2, 4)], badges: [{ sq: bad.u.slice(2, 4), text: '✗', cls: 'b-wrong' }], status: 'The blunder…' });
    await animate(ctx.replay(after.fen, it.p.moves.slice(1, 6)), gen);
  }

  LOAD.threat = async (gen) => {
    for (let tries = 0; tries < 6; tries++) {
      const p = await puzzle((x) => x.moves.length >= 3);
      const line = ctx.replay(p.fen, p.moves.slice(0, 3));
      if (line.length < 3) continue;
      const pos = line[1].fen;
      const t = await threatOf(pos, { info, replay: ctx.replay, nodes: 150000 });
      if (gen !== D.gen) return;
      if (!t?.significant) continue;
      const me = sideOf(pos), them = other(me);
      const nf = nullMoveFen(pos, false);
      D.item = { p, pos, nf, t, me, them, played: line[1], defence: line[2], answered: null };
      ctx.setOrientation(me === 'w' ? 'white' : 'black');
      const inf = info(nf);
      setView({
        fen: pos, last: [line[1].u.slice(0, 2), line[1].u.slice(2, 4)],
        legal: { color: them, dests: ctx.destsOf(inf), onMove: threatMove },
        status: `Show ${colorName(them)}'s threat`,
      });
      return;
    }
    throw new Error('No positions with a clear threat came back. Try again.');
  };
  BODY.threat = () => {
    const it = D.item;
    if (!it) return '';
    if (!it.answered) {
      return `<p class="pz-say">You're ${colorName(it.me)}. ${colorName(it.them)} has just played <b>${esc(it.played.s)}</b>. What does it threaten? Make ${colorName(it.them)}'s threatening move on the board.</p>
        <div class="row"><button data-dr="reveal">Show me</button></div>`;
    }
    return `<p class="pz-say msg ${it.right ? 'good' : 'bad'}">${it.right ? 'Right.' : it.answered === 'shown' ? '' : 'Not quite.'} ${esc(it.t.text)}</p>
      <p>The best defence is <b>${esc(it.defence.s)}</b>.</p>
      <div class="row"><button data-dr="next" class="primary">Next</button></div>`;
  };
  async function threatMove(u) {
    const it = D.item;
    if (!it || it.answered || it.checking) return;
    let right = u === it.t.u;
    if (!right) {
      it.checking = true;
      try {
        const after = ctx.apply(it.nf, u);
        const c = await compareMove({ after: after.fen, overAfter: info(after.fen).outcome, best: it.t.score, nodes: 120000 });
        right = c.drop < 0.05 && chances(c.score) > -0.5;
      } catch { right = false; }
      it.checking = false;
      if (D.item !== it || it.answered) return;
    }
    finishThreat(right ? 'right' : 'wrong', right);
  }
  function finishThreat(how, right) {
    const it = D.item;
    it.answered = how;
    it.right = right;
    if (how !== 'shown') scored(right); else scored(false);
    const t = it.t;
    setView({
      fen: it.pos, last: [it.played.u.slice(0, 2), it.played.u.slice(2, 4)],
      arrows: [{ from: t.u.slice(0, 2), to: t.u.slice(2, 4), cls: 'a-threat' }, { from: it.defence.u.slice(0, 2), to: it.defence.u.slice(2, 4), cls: 'a-hint' }],
      status: 'Threat in red, defence in green',
    });
    render();
  }

  LOAD.mistake = async (gen) => {
    const p = await puzzle((x) => (x.pre?.length || 0) >= 6 && x.moves.length >= 2);
    if (gen !== D.gen) return;
    const shown = p.pre.slice(-7);
    const k = p.pre.length - shown.length;
    const start = k > 0 ? p.pre[k - 1].fen : p.preStart;
    const blunder = ctx.replay(p.fen, [p.moves[0]]);
    const after = ctx.replay(blunder[0].fen, p.moves.slice(1, 3));
    const moves = [...shown, ...blunder, ...after];
    D.item = { p, start, moves, bad: shown.length, sel: null, answered: null, loser: sideOf(p.fen) };
    ctx.setOrientation(D.item.loser === 'w' ? 'white' : 'black');
    showMistakePly(0);
  };
  function showMistakePly(n) {
    const it = D.item;
    it.at = Math.max(0, Math.min(it.moves.length, n));
    const m = it.at ? it.moves[it.at - 1] : null;
    setView({ fen: m ? m.fen : it.start, last: m ? [m.u.slice(0, 2), m.u.slice(2, 4)] : null, status: m ? `After ${m.s}` : 'Before the first move' });
    render();
  }
  function movesListHtml(it, startFen, sel, mark = {}) {
    const parts = startFen.split(' ');
    let num = +(parts[5] || 1), turn = parts[1] || 'w', html = '';
    it.moves.forEach((m, i) => {
      if (turn === 'w') html += `<span class="n">${num}.</span>`;
      else if (i === 0) html += `<span class="n">${num}.</span><span class="muted">…</span>`;
      html += `<button data-dr="ply" data-v="${i + 1}" class="${i + 1 === it.at ? 'cur ' : ''}${sel === i ? 'sel ' : ''}${mark[i] || ''}">${esc(m.s)}</button>`;
      if (turn === 'b') num++;
      turn = turn === 'w' ? 'b' : 'w';
    });
    return `<div class="movelist dr-moves">${html}</div>`;
  }
  BODY.mistake = () => {
    const it = D.item;
    if (!it) return '';
    const mark = {};
    if (it.answered) { mark[it.bad] = 'k-blunder'; if (it.sel != null && it.sel !== it.bad) mark[it.sel] = 'k-inaccuracy'; }
    const list = movesListHtml(it, it.start, it.sel, mark);
    if (!it.answered) {
      return `<p class="pz-say">${colorName(it.loser)} lost this game in these moves. Click through them (← → work too), pick the move that lost, then press <b>That's the mistake</b>.</p>${list}
        <div class="row"><button data-dr="answer" class="primary"${it.sel == null ? ' disabled' : ''}>That's the mistake${it.sel != null ? `: ${esc(it.moves[it.sel].s)}` : ''}</button></div>`;
    }
    const b = it.moves[it.bad];
    return `<p class="pz-say msg ${it.right ? 'good' : 'bad'}">${esc(it.verdict)}</p>${list}
      <p>${esc(b.s)} lost to ${esc(lineSans(it.moves.slice(it.bad + 1), 3))}.</p>
      <div class="row"><button data-dr="next" class="primary">Next</button></div>`;
  };
  async function answerMistake() {
    const it = D.item;
    if (!it || it.answered || it.sel == null) return;
    it.answered = 'checking';
    if (it.sel === it.bad) { it.right = true; it.verdict = `Right: ${it.moves[it.bad].s} was the mistake.`; }
    else {
      const before = it.sel ? it.moves[it.sel - 1].fen : it.start;
      try {
        const best = await lineOf(before, { nodes: 120000 });
        const c = await compareMove({ after: it.moves[it.sel].fen, overAfter: info(it.moves[it.sel].fen).outcome, best: best.score, nodes: 120000 });
        if (D.item !== it) return;
        it.right = false;
        it.verdict = c.drop >= 0.2 ? `${it.moves[it.sel].s} was a mistake too, but the one that lost the game was ${it.moves[it.bad].s}.` : `Not ${it.moves[it.sel].s}: the mistake was ${it.moves[it.bad].s}.`;
      } catch {
        if (D.item !== it) return;
        it.right = false;
        it.verdict = `The mistake was ${it.moves[it.bad].s}.`;
      }
    }
    if (D.item !== it) return;
    it.answered = 'done';
    scored(it.right);
    showMistakePly(it.bad + 1);
  }

  LOAD.rank = async (gen) => {
    for (let tries = 0; tries < 5; tries++) {
      const p = await puzzle((x) => x.moves.length >= 2);
      const pos = ctx.replay(p.fen, [p.moves[0]])[0];
      const lines = (await linesOf(pos.fen, { nodes: 600000, multipv: 64 })).filter((l) => l.pv[0]);
      if (gen !== D.gen) return;
      const picked = [];
      for (const l of lines) {
        const c = chances(l.score);
        if (!picked.length || chances(picked[picked.length - 1].score) - c >= 0.12) picked.push(l);
        if (picked.length === 4) break;
      }
      if (picked.length < 4) continue;
      const me = sideOf(pos.fen);
      const cands = shuffle(picked.map((l, i) => ({ u: l.pv[0], san: ctx.replay(pos.fen, [l.pv[0]])[0]?.s, score: l.score, best: i })));
      D.item = { p, fen: pos.fen, last: pos.u, me, cands, order: [], answered: false };
      ctx.setOrientation(me === 'w' ? 'white' : 'black');
      setView({ fen: pos.fen, last: [pos.u.slice(0, 2), pos.u.slice(2, 4)], status: `${colorName(me)} to move` });
      return;
    }
    throw new Error('No position with four clearly different moves came back. Try again.');
  };
  BODY.rank = () => {
    const it = D.item;
    if (!it) return '';
    const evalOf = (c) => formatEval(it.me === 'w' ? c.score : (c.score.mate != null ? { mate: -c.score.mate } : { cp: -c.score.cp }));
    if (!it.answered) {
      return `<p class="pz-say">You're ${colorName(it.me)}. Click the moves from best to worst.</p>
        <div class="rank-list">${it.cands.map((c, i) => { const r = it.order.indexOf(i); return `<button data-dr="rankpick" data-v="${i}"${r >= 0 ? ' class="on"' : ''}><b>${r >= 0 ? r + 1 : ''}</b>${esc(c.san)}</button>`; }).join('')}</div>
        <div class="row"><button data-dr="rankclear">Start over</button></div>`;
    }
    const right = it.cands.slice().sort((a, b) => a.best - b.best);
    return `<p class="pz-say msg ${it.pairs >= 5 ? 'good' : it.pairs >= 3 ? 'warn' : 'bad'}">${it.pairs} of 6 pairs in the right order.</p>
      <ol class="rank-answer">${right.map((c) => `<li><b>${esc(c.san)}</b> <span class="muted">${esc(evalOf(c))}${it.order[c.best] != null ? '' : ''}</span> · you put it ${['first', 'second', 'third', 'fourth'][it.order.indexOf(it.cands.indexOf(c))]}</li>`).join('')}</ol>
      <div class="row"><button data-dr="next" class="primary">Next</button></div>`;
  };
  function rankPick(i) {
    const it = D.item;
    if (!it || it.answered || it.order.includes(i)) return;
    it.order.push(i);
    if (it.order.length === 4) {
      let pairs = 0;
      for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) {
        const x = it.cands[it.order[a]], y = it.cands[it.order[b]];
        if (x.best < y.best) pairs++;
      }
      it.pairs = pairs;
      it.answered = true;
      scored(pairs >= 5);
      const best = it.cands.find((c) => c.best === 0);
      setView({ ...D.view, arrows: [{ from: best.u.slice(0, 2), to: best.u.slice(2, 4), cls: 'a-hint' }] });
    }
    render();
  }

  LOAD.blind = async (gen) => {
    const hidden = D.opts.blind || 4;
    const p = await puzzle((x) => (x.pre?.length || 0) >= hidden && x.moves.length >= 2);
    if (gen !== D.gen) return;
    const pre = p.pre.slice(-(hidden - 1));
    const k = p.pre.length - pre.length;
    const shownFen = k > 0 ? p.pre[k - 1].fen : p.preStart;
    const blunder = ctx.replay(p.fen, [p.moves[0]])[0];
    const words = [...pre, blunder];
    const solver = sideOf(blunder.fen);
    D.item = { p, shownFen, words, final: blunder.fen, solver, answered: false, tries: 0 };
    ctx.setOrientation(solver === 'w' ? 'white' : 'black');
    setView({ fen: shownFen, status: `Picture the moves, then find ${colorName(solver)}'s best move` });
  };
  BODY.blind = () => {
    const it = D.item;
    const seg = `<div class="seg" id="blindSeg">${[2, 4, 6].map((n) => `<button data-dr="blindlen" data-v="${n}" aria-pressed="${(D.opts.blind || 4) === n}">${n} moves hidden</button>`).join('')}</div>`;
    if (!it) return seg;
    const parts = it.shownFen.split(' ');
    let num = +(parts[5] || 1), turn = parts[1];
    const text = it.words.map((m, i) => { const s = turn === 'w' ? `${num}. ${m.s}` : i === 0 ? `${num}… ${m.s}` : m.s; if (turn === 'b') num++; turn = turn === 'w' ? 'b' : 'w'; return s; }).join(' ');
    if (!it.answered) {
      return `${seg}<p class="pz-say">From the position on the board, these moves were played: <b class="blind-moves">${esc(text)}</b></p>
        <p>Now find ${colorName(it.solver)}'s winning move. Type it (like Nxe5 or Qh7+):</p>
        <div class="import-row"><input id="blindAns" type="text" autocomplete="off" spellcheck="false" placeholder="Your move" aria-label="Your move"><button data-dr="blindcheck" class="primary">Check</button></div>
        ${it.msg ? `<p class="msg bad">${esc(it.msg)}</p>` : ''}
        <div class="row"><button data-dr="blindshow">Show the position</button></div>`;
    }
    const sol = ctx.replay(it.final, it.p.moves.slice(1, 4));
    return `${seg}<p class="pz-say msg ${it.right ? 'good' : 'bad'}">${it.right ? 'Right!' : 'The move was'} ${esc(sol[0]?.s || '')}${sol.length > 1 ? `, and the line goes on ${esc(lineSans(sol.slice(1), 3))}` : ''}.</p>
      <div class="row"><button data-dr="next" class="primary">Next</button></div>`;
  };
  async function blindCheck(peek = false) {
    const it = D.item;
    if (!it || it.answered) return;
    const gen = D.gen;
    if (!peek) {
      const san = (D.box.querySelector('#blindAns')?.value || '').trim();
      if (!san) return;
      const r = ctx.parseMoves(`${it.final} ${san}`);
      const u = r?.moves?.[0]?.u;
      if (!u) { it.msg = `“${san}” isn't a legal move in that position.`; render(); return; }
      it.right = u === it.p.moves[1] || info(r.moves[0].fen).outcome?.kind === 'checkmate';
      if (!it.right && it.tries < 1) { it.tries++; it.msg = `${r.moves[0].s} isn't it. One more try.`; render(); return; }
    } else it.right = false;
    it.answered = true;
    scored(it.right);
    render();
    await animate(it.words, gen, 650);
    if (gen !== D.gen) return;
    await animate(ctx.replay(it.final, it.p.moves.slice(1, 4)), gen, 750);
  }

  async function mastersJson(fen, extra = '') {
    const r = await fetch(`${MASTERS}?fen=${encodeURIComponent(fen)}${extra}`, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(r.status === 429 ? 'lichess asked to slow down. Try again in a minute.' : `The masters database answered ${r.status}.`);
    return r.json();
  }
  LOAD.guess = async (gen) => {
    let fen = ctx.startFen;
    const depth = 2 + Math.floor(Math.random() * 5);
    for (let i = 0; i < depth; i++) {
      const j = await mastersJson(fen, '&moves=6&topGames=0');
      const ms = (j.moves || []).filter((m) => m.white + m.draws + m.black > 200);
      if (!ms.length) break;
      const tot = ms.reduce((a, m) => a + m.white + m.draws + m.black, 0);
      let r = Math.random() * tot, pick = ms[0];
      for (const m of ms) { r -= m.white + m.draws + m.black; if (r <= 0) { pick = m; break; } }
      fen = ctx.apply(fen, pick.uci).fen;
      if (gen !== D.gen) return;
    }
    const j = await mastersJson(fen, '&moves=0&topGames=15');
    const games = j.topGames || [];
    if (!games.length) throw new Error('No master games came back. Try again.');
    const g = games[Math.floor(Math.random() * games.length)];
    const pr = await fetch(`${MASTERS}/pgn/${encodeURIComponent(g.id)}`, { headers: { Accept: 'application/x-chess-pgn' } });
    if (!pr.ok) throw new Error(`The masters database answered ${pr.status}.`);
    const pgn = await pr.text();
    const parsed = ctx.parseMoves(pgn);
    if (!parsed || parsed.moves.length < 30) throw new Error('That game was too short. Try again.');
    if (gen !== D.gen) return;
    const winner = g.winner === 'black' ? 'b' : 'w';
    const h = parsed.headers || {};
    let at = Math.max(18, Math.floor(parsed.moves.length / 3));
    const startTurn = (k) => (k === 0 ? parsed.start_fen : parsed.moves[k - 1].fen).split(' ')[1];
    if (startTurn(at) !== winner) at++;
    D.item = {
      moves: parsed.moves, start: parsed.start_fen, me: winner, at, guesses: 0, max: 15, points: 0, last: null,
      who: `${h.White || g.white?.name || '?'} – ${h.Black || g.black?.name || '?'}${h.Date ? `, ${String(h.Date).slice(0, 4)}` : ''}${h.Event ? `, ${h.Event}` : ''}`,
    };
    ctx.setOrientation(winner === 'w' ? 'white' : 'black');
    guessShow();
  };
  function guessFen(k) { const it = D.item; return k === 0 ? it.start : it.moves[k - 1].fen; }
  function guessShow(arrows = []) {
    const it = D.item;
    const fen = guessFen(it.at);
    const prev = it.at ? it.moves[it.at - 1] : null;
    const over = it.guesses >= it.max || it.at >= it.moves.length;
    setView({
      fen, last: prev ? [prev.u.slice(0, 2), prev.u.slice(2, 4)] : null, arrows,
      legal: over || it.busy ? null : { color: it.me, dests: ctx.destsOf(info(fen)), onMove: guessMove },
      status: over ? 'Game over' : `Your guess for ${colorName(it.me)}`,
    });
    render();
  }
  async function guessMove(u) {
    const it = D.item;
    if (!it || it.busy) return;
    it.busy = true;
    const fen = guessFen(it.at);
    const gm = it.moves[it.at];
    const mine = ctx.apply(fen, u);
    let pts = 0, say;
    if (u === gm.u) { pts = 5; say = `Exactly ${gm.s}: 5 points.`; }
    else {
      try {
        const ref = await compareMove({ after: gm.fen, overAfter: info(gm.fen).outcome, best: { cp: 0 }, nodes: 150000 });
        const c = await compareMove({ after: mine.fen, overAfter: info(mine.fen).outcome, best: ref.score, nodes: 150000 });
        const d = c.drop;
        pts = d < 0.02 ? 4 : d < 0.06 ? 3 : d < 0.12 ? 1 : 0;
        say = `The master played ${gm.s}. Your ${mine.san} is ${pts === 4 ? 'just as good, Stockfish says' : pts === 3 ? 'nearly as good' : pts === 1 ? 'a bit worse' : 'clearly worse'}: ${pts} point${pts === 1 ? '' : 's'}.`;
      } catch { say = `The master played ${gm.s}.`; }
      if (D.item !== it) return;
    }
    it.points += pts;
    it.guesses++;
    it.last = say;
    D.score.points += pts;
    logActivity('drills');
    it.busy = false;
    it.at++;
    guessShow([{ from: gm.u.slice(0, 2), to: gm.u.slice(2, 4), cls: 'a-hint' }]);
    if (it.at < it.moves.length && it.guesses < it.max) {
      it.busy = true;
      guessShow([{ from: gm.u.slice(0, 2), to: gm.u.slice(2, 4), cls: 'a-hint' }]);
      await sleep(900);
      if (D.item !== it) return;
      it.at++;
      it.busy = false;
      guessShow();
    }
  }
  BODY.guess = () => {
    const it = D.item;
    if (!it) return '';
    const over = it.guesses >= it.max || it.at >= it.moves.length;
    return `<p class="field-note">${esc(it.who)}</p>
      <p class="pz-say">${over ? `Done: <b>${it.points}</b> points from ${it.guesses} guesses (${Math.round((it.points / Math.max(1, it.guesses * 5)) * 100)}% of the most).` : `You're ${colorName(it.me)}. Guess move ${it.guesses + 1} of ${it.max}: play it on the board.`}</p>
      ${it.last ? `<p class="msg">${esc(it.last)}</p>` : ''}
      <div class="row">${over ? '<button data-dr="next" class="primary">Another game</button>' : ''}</div>`;
  };

  LOAD.vision = async () => {
    const mode = D.opts.vision || 'find';
    const flip = D.opts.visionFlip ? 'black' : 'white';
    ctx.setOrientation(flip);
    D.item = { mode, found: 0, wrong: 0, t0: null, ends: null, target: null, timer: null, path: [], over: false };
    if (mode === 'knight') knightNew();
    else visionNew();
  };
  const randSq = () => FILES[Math.floor(Math.random() * 8)] + (1 + Math.floor(Math.random() * 8));
  function visionNew() {
    const it = D.item;
    it.target = randSq();
    const empty = '8/8/8/8/8/8/8/8 w - - 0 1';
    if (it.mode === 'find') {
      board.onSquareClick = visionClick;
      setView({ fen: empty, status: `Click ${it.target}` });
    } else {
      setView({ fen: empty, marks: { [it.target]: 'hint' }, status: 'Name the highlighted square' });
    }
    render();
    if (it.mode === 'name') setTimeout(() => D.box?.querySelector('#visionAns')?.focus({ preventScroll: true }), 0);
  }
  function visionStart() {
    const it = D.item;
    if (it.t0) return;
    it.t0 = performance.now();
    it.ends = it.t0 + 30000;
    it.timer = setInterval(() => {
      const left = Math.max(0, it.ends - performance.now());
      const el = D.box?.querySelector('#visionClock');
      if (el) el.textContent = (left / 1000).toFixed(0);
      if (left <= 0) visionEnd();
    }, 200);
  }
  function visionEnd() {
    const it = D.item;
    if (!it || it.over) return;
    clearInterval(it.timer);
    it.over = true;
    board.onSquareClick = null;
    const best = ctx.store.get(`visionBest.${it.mode}.${D.opts.visionFlip ? 'b' : 'w'}`, 0);
    if (it.found > best) ctx.store.set(`visionBest.${it.mode}.${D.opts.visionFlip ? 'b' : 'w'}`, it.found);
    it.best = Math.max(best, it.found);
    scored(it.found >= 15);
    setView({ fen: '8/8/8/8/8/8/8/8 w - - 0 1', status: 'Time' });
    render();
  }
  function visionClick(sq) {
    if (document.body.dataset.page !== 'lessons') return;
    const it = D.item;
    if (!it || it.over || it.mode !== 'find') return;
    visionStart();
    if (sq === it.target) { it.found++; visionNew(); }
    else { it.wrong++; setView({ ...D.view, marks: { [sq]: 'wrong' } }); }
  }
  function visionName() {
    const it = D.item;
    const el = D.box?.querySelector('#visionAns');
    const v = (el?.value || '').trim().toLowerCase();
    if (!v) return;
    visionStart();
    if (v === it.target) it.found++; else it.wrong++;
    visionNew();
  }
  const knightHops = (s) => {
    const f = s.charCodeAt(0) - 97, r = +s[1] - 1;
    return [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]].map(([a, b]) => [f + a, r + b]).filter(([a, b]) => a >= 0 && a < 8 && b >= 0 && b < 8).map(([a, b]) => FILES[a] + (b + 1));
  };
  const knightDistance = (a, b) => {
    const seen = new Map([[a, 0]]), q = [a];
    while (q.length) { const s = q.shift(); if (s === b) return seen.get(s); for (const t of knightHops(s)) if (!seen.has(t)) { seen.set(t, seen.get(s) + 1); q.push(t); } }
    return Infinity;
  };
  function knightNew() {
    const it = D.item;
    let from, to, d;
    do { from = randSq(); to = randSq(); d = knightDistance(from, to); } while (d < 2 || d > 5);
    Object.assign(it, { from, to, d, at: from, path: [], over: false });
    board.onSquareClick = knightClick;
    knightShow();
  }
  function knightShow() {
    const it = D.item;
    const pl = new Map([[it.at, 'N']]);
    const fen = (() => { const rows = []; for (let r = 7; r >= 0; r--) { let row = '', e = 0; for (let f = 0; f < 8; f++) { const s = FILES[f] + (r + 1); if (pl.has(s)) { if (e) row += e; e = 0; row += 'N'; } else e++; } if (e) row += e; rows.push(row); } return rows.join('/') + ' w - - 0 1'; })();
    const marks = { [it.to]: 'hint' };
    for (const s of it.path) marks[s] = marks[s] || 'right';
    setView({ fen, marks, status: `Knight to ${it.to}` });
    render();
  }
  function knightClick(sq) {
    if (document.body.dataset.page !== 'lessons') return;
    const it = D.item;
    if (!it || it.mode !== 'knight' || it.over) return;
    if (!knightHops(it.at).includes(sq)) { setView({ ...D.view, marks: { ...D.view.marks, [sq]: 'wrong' } }); return; }
    it.path.push(sq);
    it.at = sq;
    if (sq === it.to) {
      it.over = true;
      it.right = it.path.length === it.d;
      scored(it.right);
    }
    knightShow();
  }
  BODY.vision = () => {
    const it = D.item;
    const seg = `<div class="seg" id="visionSeg">${[['find', 'Find the square'], ['name', 'Name the square'], ['knight', 'Knight routes']].map(([v, l]) => `<button data-dr="visionmode" data-v="${v}" aria-pressed="${(D.opts.vision || 'find') === v}">${l}</button>`).join('')}</div>
      <div class="checks"><label><input type="checkbox" data-dr="visionflip"${D.opts.visionFlip ? ' checked' : ''}> From Black's side</label></div>`;
    if (!it) return seg;
    if (it.mode === 'knight') {
      return `${seg}<p class="pz-say ${it.over ? 'msg ' + (it.right ? 'good' : 'warn') : ''}">${it.over ? (it.right ? `Shortest route: ${it.d} moves.` : `There in ${it.path.length} moves; the shortest takes ${it.d}.`) : `Take the knight from ${it.from} to ${it.to} (highlighted) in as few moves as you can: click each square it lands on.`}</p>
        <div class="row">${it.over ? '<button data-dr="next" class="primary">Next</button>' : '<button data-dr="next">New route</button>'}</div>`;
    }
    if (it.over) {
      return `${seg}<p class="pz-say msg good">${it.found} in 30 seconds${it.wrong ? `, ${it.wrong} wrong` : ''}. Best: ${it.best}.</p><div class="row"><button data-dr="next" class="primary">Again</button></div>`;
    }
    const clock = `<span class="clock" id="visionClock">${it.t0 ? Math.max(0, Math.round((it.ends - performance.now()) / 1000)) : 30}</span>`;
    if (it.mode === 'find') return `${seg}<div class="pz-rush">${clock}<span><b>${it.found}</b> found</span></div><p class="pz-say">Click <b class="big-sq">${it.target}</b>${it.t0 ? '' : ' (the clock starts with your first click)'}.</p>`;
    return `${seg}<div class="pz-rush">${clock}<span><b>${it.found}</b> named</span></div><p class="pz-say">Which square is highlighted?</p>
      <div class="import-row"><input id="visionAns" type="text" maxlength="2" autocomplete="off" spellcheck="false" placeholder="e4" aria-label="Square name"><button data-dr="visionname" class="primary">Enter</button></div>`;
  };

  function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
  const hash = (str) => { let h = 2166136261; for (const ch of str) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  LOAD.retro = async (gen) => {
    const daily = D.opts.retroDaily !== false && !D.retroSkipDaily;
    const d = new Date();
    const seed = daily ? hash(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`) : (Math.random() * 2 ** 32) >>> 0;
    const rand = rng(seed);
    for (let tries = 0; tries < 8; tries++) {
      const n = 4 + Math.floor(rand() * 5);
      let fen = ctx.startFen;
      for (let i = 0; i < n; i++) {
        const legal = info(fen).legal;
        if (!legal.length) break;
        fen = ctx.apply(fen, legal[Math.floor(rand() * legal.length)].u).fen;
      }
      if (info(fen).outcome) continue;
      const res = await ctx.solveRetro({ start_fen: null, target_fen: fen, mode: 'shortest', max_solutions: 40, time_limit_ms: 5000, match_opts: {} });
      if (gen !== D.gen) return;
      const rep = res?.report;
      if (!res?.ok || !rep?.shortest_plies || rep.shortest_plies < 3) continue;
      const count = rep.shortest_game_count ?? rep.solutions?.length ?? 0;
      if (count > 60 && tries < 6) continue;
      D.item = { target: fen, n: rep.shortest_plies, count, proven: !!rep.proven_shortest, sol: rep.solutions?.[0]?.uci || null, moves: [], daily, solved: false };
      ctx.setOrientation('white');
      retroShow();
      return;
    }
    throw new Error('The solver didn\'t come up with a good puzzle in time. Try again.');
  };
  function retroFen() { const it = D.item; return it.moves.length ? it.moves[it.moves.length - 1].fen : ctx.startFen; }
  function retroShow() {
    const it = D.item;
    const fen = retroFen();
    const last = it.moves[it.moves.length - 1];
    const done = it.moves.length >= it.n || it.solved;
    setView({ fen, last: last ? [last.u.slice(0, 2), last.u.slice(2, 4)] : null, legal: done ? null : { color: 'both', dests: ctx.destsOf(info(fen)), onMove: retroMove }, status: `Move ${it.moves.length} of ${it.n}` });
    render();
  }
  function retroMove(u) {
    const it = D.item;
    const r = ctx.apply(retroFen(), u);
    if (!r.ok) return;
    it.moves.push({ u, s: r.san, fen: r.fen });
    if (it.moves.length >= it.n) {
      const key = (f) => f.split(' ').slice(0, 4).join(' ');
      it.solved = key(r.fen) === key(it.target);
      it.checked = true;
      if (it.solved || !it.counted) { it.counted = true; scored(it.solved); }
    }
    retroShow();
  }
  BODY.retro = () => {
    const it = D.item;
    if (!it) return '';
    const mini = ctx.miniBoard(it.target, { size: 150 });
    const sol = it.showSol && it.sol ? ctx.replay(ctx.startFen, it.sol).map((m, i) => (i % 2 ? m.s : `${i / 2 + 1}. ${m.s}`)).join(' ') : '';
    return `<div class="target">${mini}<div style="display:grid;gap:6px"><strong>${it.daily ? 'Today\'s retro: reach' : 'Reach'} this position in exactly ${it.n} moves (plies)</strong>
      <span class="muted small">Play both sides from the start. ${it.count === 1 ? 'There is exactly one way.' : `There are ${it.count} ways${it.proven ? '' : ' or more'}.`}</span></div></div>
      <p class="pz-say ${it.checked ? 'msg ' + (it.solved ? 'good' : 'bad') : ''}">${it.solved ? 'Solved!' : it.checked ? 'That\'s not the position. Undo or start over.' : `${it.moves.length} of ${it.n} played: ${esc(it.moves.map((m) => m.s).join(' ')) || 'make the first move'}.`}</p>
      ${sol ? `<p>One solution: <b>${esc(sol)}</b></p>` : ''}
      <div class="row"><button data-dr="retroundo"${it.moves.length && !it.solved ? '' : ' disabled'}>Undo</button><button data-dr="retroreset">Start over</button>${it.solved ? '' : '<button data-dr="retrosol">Show a solution</button>'}<button data-dr="retronew"${it.solved ? ' class="primary"' : ''}>A new puzzle</button></div>`;
  };

  function onClick(e) {
    const b = e.target.closest('[data-dr]');
    if (!b) return false;
    const act = b.dataset.dr, v = b.dataset.v;
    const it = D.item;
    if (act === 'next') next();
    else if (act === 'pick') pickBlunder(v);
    else if (act === 'lichess' && it?.p?.id) window.open(`https://lichess.org/training/${encodeURIComponent(it.p.id)}`, '_blank', 'noopener');
    else if (act === 'reveal' && it && !it.answered) finishThreat('shown', false);
    else if (act === 'ply' && it) { if (!it.answered) it.sel = +v - 1; showMistakePly(+v); }
    else if (act === 'answer') answerMistake();
    else if (act === 'rankpick') rankPick(+v);
    else if (act === 'rankclear' && it) { it.order = []; render(); }
    else if (act === 'blindlen') { D.opts.blind = +v; saveOpts(); next(); }
    else if (act === 'blindcheck') blindCheck(false);
    else if (act === 'blindshow') blindCheck(true);
    else if (act === 'visionmode') { D.opts.vision = v; saveOpts(); clearInterval(D.item?.timer); next(); }
    else if (act === 'visionflip') { D.opts.visionFlip = b.checked; saveOpts(); clearInterval(D.item?.timer); next(); }
    else if (act === 'visionname') visionName();
    else if (act === 'retroundo' && it) { it.moves.pop(); it.checked = false; retroShow(); }
    else if (act === 'retroreset' && it) { it.moves = []; it.checked = false; it.solved = false; retroShow(); }
    else if (act === 'retrosol' && it) { it.showSol = true; render(); }
    else if (act === 'retronew') { D.retroSkipDaily = true; next(); }
    else return false;
    return true;
  }

  function onKey(e) {
    if (D.kind === 'blind' && e.key === 'Enter' && e.target.id === 'blindAns') { blindCheck(false); return true; }
    if (D.kind === 'vision' && e.key === 'Enter' && e.target.id === 'visionAns') { visionName(); return true; }
    return false;
  }

  function nav(where) {
    if (D.kind !== 'mistake' || !D.item) return false;
    const n = D.item.moves.length;
    showMistakePly({ first: 0, prev: D.item.at - 1, next: D.item.at + 1, last: n }[where]);
    return true;
  }

  function open(kind, box) {
    close();
    D.kind = kind;
    D.box = box;
    D.score = { done: 0, right: 0, points: 0 };
    D.view = null;
    next();
  }

  function close() {
    D.gen++;
    clearInterval(D.item?.timer);
    board.onSquareClick = null;
    D.kind = null;
    D.item = null;
    D.view = null;
  }

  return { open, close, renderBoard, onClick, onKey, nav, render, state: D };
}
