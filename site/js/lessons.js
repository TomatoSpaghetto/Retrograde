import { tablebase } from './cloud.js';
import { lessonProgress, setLessonProgress, dueCards, puzzleState, themeName } from './puzzles.js';
import { createDrills, DRILLS } from './drills.js';
import { createConvert, convertCards } from './convert.js';
import { createOpenings } from './openings.js';
import { streak, dayCounts, recentDays, logActivity } from './plan.js';
import { reviewHistory } from './review.js';

export const ENDGAMES = [
  {
    id: 'kqk', title: 'Queen and king mate', level: 'Beginner', side: 'w', goal: 'win', done: 'mate',
    fen: '8/8/8/4k3/8/8/8/1Q2K3 w - - 0 1',
    about: 'The queen boxes the king in and your king helps finish it off. Keep the queen a knight\'s move from the enemy king so the box shrinks every move, then bring your king up and mate on the edge.',
    tips: ['The enemy king\'s box should only ever get smaller.', 'When it has just two squares left, stop squeezing and bring your king over: that\'s when stalemates happen.', 'Mate comes on the edge, with your king guarding the queen or facing the enemy king.'],
  },
  {
    id: 'krk', title: 'Rook and king mate', level: 'Beginner', side: 'w', goal: 'win', done: 'mate',
    fen: '8/8/8/4k3/8/8/8/R3K3 w - - 0 1',
    about: 'A rook can\'t mate alone: it cuts the king off along a rank or file, and your king pushes it back one line at a time.',
    tips: ['Cut the king off along a rank or file.', 'Walk your king towards it. When the kings face each other with one square between them, check from the side to push it back a line.', 'If your king can\'t face it yet, make a waiting move with the rook along its line.', 'If the king attacks your rook, move the rook to the far end of its line.'],
  },
  {
    id: 'kpk-lead', title: 'King in front of the pawn', level: 'Beginner', side: 'w', goal: 'win', done: 'promote',
    fen: '8/8/4k3/8/8/4K3/4P3/8 w - - 0 1',
    about: 'With king and pawn against king, the pawn can\'t walk alone: your king has to go first and clear the way.',
    tips: ['Lead with the king and get it in front of the pawn.', 'Pushing the pawn early lets the defending king block it.', 'If your king reaches a square two ranks in front of the pawn (or one beside it), the pawn queens.'],
  },
  {
    id: 'kpk-opp', title: 'Take the opposition', level: 'Intermediate', side: 'w', goal: 'win', done: 'promote',
    fen: '8/4k3/8/5K2/4P3/8/8/8 w - - 0 1',
    about: 'Kings facing each other with one square between them: whoever doesn\'t have to move holds the opposition, and the other king must give way. Here it decides whether the pawn queens.',
    tips: ['Put your king right in front of the enemy king with one square between them.', 'When it steps aside, walk past it; the pawn follows.', 'Only one move wins here. Every other move lets Black take the opposition.'],
  },
  {
    id: 'square', title: 'Outrun the king', level: 'Beginner', side: 'w', goal: 'win', done: 'promote',
    fen: '8/8/8/k7/8/8/6P1/K7 w - - 0 1',
    about: 'Picture a square from the pawn to its promotion square. If the enemy king can step inside it, it catches the pawn; if not, the pawn queens on its own.',
    tips: ['Count the square from where the pawn will stand after its move.', 'A pawn on its starting square can move two squares, and here that\'s the only way to stay out of reach.'],
  },
  {
    id: 'kpk-hold', title: 'Hold the draw against a pawn', level: 'Intermediate', side: 'b', goal: 'draw', hold: 15,
    fen: '8/8/4k3/8/4PK2/8/8/8 b - - 0 1',
    about: 'Defending against king and pawn, your king belongs in front of the pawn. Use the opposition so the attacking king can\'t get past.',
    tips: ['Face the attacking king with one square between whenever you can.', 'When you have to give ground, step straight back rather than to the side.', 'Only one move holds right now. Hold the draw for 15 moves.'],
  },
  {
    id: 'qvp', title: 'Queen against a pawn on the 7th', level: 'Intermediate', side: 'w', goal: 'win', done: 'capture',
    fen: '8/8/8/8/1K6/8/2kp4/7Q w - - 0 1',
    about: 'A pawn one step from queening with its king beside it can still be stopped: check until the king has to stand in front of its pawn, and each time bring your own king a step closer. (Against a rook or bishop pawn the defender can often save itself with stalemate tricks; a centre pawn like this one loses.)',
    tips: ['Check, or pin the pawn, so it never gets to queen.', 'Each time the king blocks its own pawn, you get a free move for your king.', 'With your king close, win the pawn.'],
  },
  {
    id: 'lucena', title: 'Lucena: build a bridge', level: 'Advanced', side: 'w', goal: 'win', done: 'promote',
    fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1',
    about: 'The rook endgame win every player needs: your pawn on the 7th with your king in front of it, the enemy king cut off. The trick is to shield your king from the checks with your own rook.',
    tips: ['Check once to push the enemy king one more file away.', 'Bring your rook to the 4th rank: that\'s the bridge.', 'Walk your king out. When the checks reach the 4th rank, block one with your rook and the pawn queens.'],
  },
  {
    id: 'philidor', title: 'Philidor: the third-rank defence', level: 'Advanced', side: 'b', goal: 'draw', hold: 15,
    fen: '4k3/R7/1r6/4PK2/8/8/8/8 b - - 0 1',
    about: 'The rook endgame draw every player needs: your rook on your third rank keeps the enemy king out. When the pawn steps onto that rank, the king loses its cover, so go to the far end of the board and check from behind.',
    tips: ['King in front of the pawn, rook on your third rank (here the 6th).', 'Stay on that rank until the pawn moves onto it.', 'Then swing the rook to the far end and check from behind: the king has nowhere to hide. Hold for 15 moves.'],
  },
  {
    id: 'kbbk', title: 'Two bishops mate', level: 'Advanced', side: 'w', goal: 'win', done: 'mate',
    fen: '8/8/8/4k3/8/8/8/2B1KB2 w - - 0 1',
    about: 'Side by side, two bishops make a wall the king can\'t cross. Push it into a corner, where they mate with your king\'s help.',
    tips: ['Keep the bishops on neighbouring diagonals, next to each other.', 'Use your king to take squares away and shrink the area step by step.', 'The mate comes in a corner.'],
  },
  {
    id: 'kbnk', title: 'Bishop and knight mate', level: 'Expert', side: 'w', goal: 'win', done: 'mate',
    fen: '8/8/8/4k3/8/8/8/1N2KB2 w - - 0 1',
    about: 'The hardest basic mate. It can only be forced in a corner your bishop covers: this bishop is light-squared, so h1 or a8. Push the king to the edge, then drive it along the edge to the right corner.',
    tips: ['Mate only works in a corner of the bishop\'s colour.', 'Drive the king to the edge with all three pieces working together.', 'If it runs to the wrong corner, chase it along the edge with knight and bishop while your king keeps it there.'],
  },
];

export const PATTERNS = [
  { id: 'p-mate1', theme: 'mateIn1', title: 'Mate in one', about: 'Look at every check first: one of them is mate. Ask what squares the king could run to, and which piece covers them.' },
  { id: 'p-backrank', theme: 'backRankMate', title: 'Back-rank mate', about: 'A king behind its own unmoved pawns has no air. A rook or queen landing on the back rank mates, unless something can block or take it.' },
  { id: 'p-smother', theme: 'smotheredMate', title: 'Smothered mate', about: 'A king boxed in by its own pieces can be mated by a lone knight. It often starts with a queen sacrifice that forces a piece onto the last free square.' },
  { id: 'p-fork', theme: 'fork', title: 'Forks', about: 'One piece attacks two at once, and only one can be saved. Knights are the classic forkers, but every piece can do it, pawns included.' },
  { id: 'p-pin', theme: 'pin', title: 'Pins', about: 'A pinned piece can\'t move without exposing something worth more behind it. Attack it again, or pile up on it, while it\'s stuck.' },
  { id: 'p-skewer', theme: 'skewer', title: 'Skewers', about: 'A pin turned round: the valuable piece is in front. When it gets out of the way, the piece behind it falls.' },
  { id: 'p-disc', theme: 'discoveredAttack', title: 'Discovered attacks', about: 'Moving one piece uncovers an attack by another. The piece that moves can make a threat of its own, so the opponent can\'t answer both.' },
  { id: 'p-double', theme: 'doubleCheck', title: 'Double check', about: 'Check from two pieces at once can\'t be blocked or captured away: the king has to move, often into a mate.' },
  { id: 'p-deflect', theme: 'deflection', title: 'Deflection', about: 'Lure a defender away from the square or piece it guards, often by offering it something to take.' },
  { id: 'p-attract', theme: 'attraction', title: 'Attraction', about: 'Force a piece, usually the king, onto a square where it can be hit, often with a sacrifice it must take.' },
  { id: 'p-hanging', theme: 'hangingPiece', title: 'Hanging pieces', about: 'Before anything else, look for pieces that aren\'t defended enough, yours and theirs.' },
  { id: 'p-promote', theme: 'promotion', title: 'Promotion', about: 'Clear the way for a pawn to queen: deflect the blocker, win the race, or sacrifice to break through.' },
];

const colorName = (c) => (c === 'b' ? 'Black' : 'White');
const pieces = (fen) => (fen.split(' ')[0].match(/[pnbrqk]/gi) || []).length;
const pawns = (fen) => (fen.split(' ')[0].match(/p/gi) || []).length;

export function createLessons(ctx) {
  const { $, esc, board, info } = ctx;
  const L = { cur: null, busy: false, mode: 'list' };
  const drills = createDrills(ctx);
  const convert = createConvert(ctx);
  const openings = createOpenings(ctx);
  const SUB = { drill: drills, convert, openings };

  function stars(n) { return n ? '★'.repeat(n) + '☆'.repeat(3 - n) : ''; }

  function weakestTheme() {
    const seen = new Map();
    const skip = new Set(['short', 'long', 'veryLong', 'oneMove', 'advantage', 'crushing', 'equality', 'middlegame', 'endgame', 'opening', 'master', 'masterVsMaster', 'superGM', 'mate']);
    for (const h of puzzleState().history.slice(-200)) for (const t of h.themes || []) {
      if (skip.has(t)) continue;
      const e = seen.get(t) || { n: 0, ok: 0 };
      e.n++; if (h.solved) e.ok++;
      seen.set(t, e);
    }
    const weak = [...seen.entries()].filter(([t, e]) => e.n >= 4 && PATTERNS.some((p) => p.theme === t)).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n)[0];
    if (weak) return weak[0];
    const prog = lessonProgress();
    return PATTERNS.find((p) => !prog[p.id]?.done)?.theme || null;
  }

  function planTasks() {
    const c = dayCounts();
    const prog = lessonProgress();
    const tasks = [];
    const due = dueCards().length;
    if (due || c.mistakes) tasks.push({ text: due ? `Practise your mistakes: ${due} due` : 'Your mistakes, practised', prog: c.mistakes || 0, of: (c.mistakes || 0) + due, go: 'mistakes' });
    tasks.push({ text: 'Solve 10 rated puzzles', prog: c.puzzles || 0, of: 10, go: 'puzzles' });
    const weak = weakestTheme();
    if (weak) tasks.push({ text: `Work on ${themeName(weak).toLowerCase()}: 10 puzzles`, prog: c.patterns || 0, of: 1, go: 'theme:' + weak });
    tasks.push({ text: 'Blunder check: 5 positions', prog: c.drills || 0, of: 5, go: 'drill:blunder' });
    const eg = ENDGAMES.find((l) => (prog[l.id]?.stars || 0) < 3);
    if (eg) tasks.push({ text: `Endgame: ${eg.title.toLowerCase()}`, prog: c.lessons || 0, of: 1, go: 'endgame:' + eg.id });
    const lg = ctx.loadedGame();
    const reviewed = new Set(reviewHistory().map((r) => r.url).filter(Boolean));
    if (lg?.moves?.length && !(lg.meta?.url && reviewed.has(lg.meta.url))) tasks.push({ text: 'Review the game you loaded', prog: c.reviews || 0, of: 1, go: 'review' });
    return tasks.slice(0, 6);
  }

  function planHtml() {
    const st = streak();
    const tasks = planTasks();
    const days = recentDays(14).map((d) => `<i class="${d.count >= st.goal ? 'full' : d.count ? 'part' : ''}" title="${d.day}: ${d.count}"></i>`).join('');
    const rows = tasks.map((t) => {
      const done = t.prog >= t.of;
      return `<li class="${done ? 'done' : ''}"><span class="tick" aria-hidden="true">${done ? '✓' : ''}</span><span class="what">${esc(t.text)}${t.of > 1 ? ` <span class="muted">${Math.min(t.prog, t.of)}/${t.of}</span>` : ''}</span>${done ? '' : `<button data-plan="${esc(t.go)}">Go</button>`}</li>`;
    }).join('');
    return `<section class="ls-sec plan"><div class="plan-head"><h3>Today</h3><span class="streak"><b>${st.days}</b>-day streak</span><span class="days" aria-label="The last two weeks">${days}</span></div>
      <p class="field-note">${st.todayDone ? 'Today counts towards your streak.' : `${st.todayCount} of ${st.goal} things done today to keep the streak going (puzzles, drills, lessons).`}</p>
      <ul class="plan-list">${rows}</ul></section>`;
  }

  function renderList() {
    const prog = lessonProgress();
    const card = (l, kind) => {
      const p = prog[l.id];
      const sub = kind === 'end'
        ? `${l.level} · ${l.goal === 'draw' ? 'hold the draw' : l.done === 'mate' ? 'checkmate' : 'win'}${p?.stars ? ` · <span class="stars">${stars(p.stars)}</span>` : ''}`
        : `10 puzzles${p?.best != null ? ` · best ${p.best}/${p.of || 10}` : ''}`;
      return `<button data-lesson="${l.id}"${p?.done ? ' class="done"' : ''}><span class="who">${esc(l.title)}</span><span class="sub">${sub}</span></button>`;
    };
    const cv = convertCards();
    const nConv = cv.filter((c) => c.kind === 'convert').length, nHold = cv.filter((c) => c.kind === 'hold').length;
    $('lessonList').innerHTML = planHtml() + `
      <section class="ls-sec"><h3>Drills</h3>
        <div class="ls-grid">${DRILLS.map((d) => `<button data-drill="${d.id}"><span class="who">${esc(d.title)}</span><span class="sub">${esc(d.about)}</span></button>`).join('')}</div></section>
      <section class="ls-sec"><h3>Endgames against perfect defence</h3>
        <p class="field-note">You play against lichess's endgame tablebase: it always finds the best defence, and tells you the moment a win (or a draw) slips away.</p>
        <div class="ls-grid">${ENDGAMES.map((l) => card(l, 'end')).join('')}</div></section>
      <section class="ls-sec"><h3>Tactics and mating patterns</h3>
        <p class="field-note">A short explanation, then ten puzzles of that theme from lichess's puzzle database, a little below your puzzle rating.</p>
        <div class="ls-grid">${PATTERNS.map((l) => card(l, 'pat')).join('')}</div></section>
      <section class="ls-sec"><h3>From your games</h3>
        <p class="field-note">Positions from the games you've reviewed (with your chess.com username known), replayed against full-strength Stockfish.</p>
        <div class="ls-grid"><button data-sub="convert" data-v="convert"><span class="who">Convert the win</span><span class="sub">${nConv ? `${nConv} position${nConv === 1 ? '' : 's'} where you were winning and didn't win` : 'Review your games to collect positions'}</span></button>
        <button data-sub="convert" data-v="hold"><span class="who">Hold the draw</span><span class="sub">${nHold ? `${nHold} position${nHold === 1 ? '' : 's'} where it was level and you lost` : 'Review your games to collect positions'}</span></button></div></section>
      <section class="ls-sec"><h3>Openings</h3>
        <div class="ls-grid"><button data-sub="openings"><span class="who">Opening trainer</span><span class="sub">Your repertoire from your games, master theory, and drills</span></button></div></section>`;
  }

  function show(which) {
    $('lessonList').hidden = which !== 'list';
    $('lessonBox').hidden = which === 'list';
  }

  function openSub(name, arg) {
    closeSub();
    L.cur = null;
    L.mode = name;
    show('lesson');
    if (name === 'drill') drills.open(arg, $('lessonBox'));
    else if (name === 'convert') convert.open($('lessonBox'), arg);
    else openings.open($('lessonBox'));
  }

  function closeSub() {
    if (SUB[L.mode]) SUB[L.mode].close();
    L.mode = 'list';
  }

  function backToList() {
    closeSub();
    L.cur = null;
    renderList();
    show('list');
    ctx.render();
  }

  async function startEndgame(l) {
    closeSub();
    L.mode = 'endgame';
    L.cur = { l, fen: l.fen, last: null, history: [{ fen: l.fen, last: null }], moves: 0, slips: 0, hints: 0, state: 'loading', msg: '', cls: '', arrows: [], par: null, slipInfo: null };
    ctx.setOrientation(l.side === 'w' ? 'white' : 'black');
    show('lesson');
    renderLesson();
    ctx.render();
    const tb = await tablebase(l.fen);
    if (L.cur?.l !== l) return;
    if (!tb) { setMsg('Couldn\'t reach the endgame tablebase (tablebase.lichess.ovh). Check the connection and press Restart.', 'bad', 'error'); return; }
    if (l.done === 'mate' && tb.dtm) L.cur.par = Math.ceil(Math.abs(tb.dtm) / 2);
    L.cur.state = 'user';
    setMsg(l.goal === 'draw' ? `You're ${colorName(l.side)}. Hold the draw.` : `You're ${colorName(l.side)}. ${l.done === 'mate' ? 'Checkmate' : l.done === 'promote' ? 'Queen the pawn' : 'Win the pawn'} against perfect defence.`, '', 'user');
  }

  function setMsg(msg, cls, state) {
    if (!L.cur) return;
    L.cur.msg = msg;
    L.cur.cls = cls;
    if (state) L.cur.state = state;
    renderLesson();
    ctx.render();
  }

  function holds(l, category) {
    if (l.goal === 'win') return category === 'loss' || category === 'maybe-loss';
    return category !== 'win' && category !== 'maybe-win';
  }

  async function onMove(u) {
    const c = L.cur;
    if (!c || c.state !== 'user' || c.busy) return;
    const l = c.l;
    const before = c.fen;
    const r = ctx.apply(before, u);
    if (!r.ok) return;
    c.busy = true;
    c.prev = { fen: before, last: c.last };
    c.fen = r.fen;
    c.last = [u.slice(0, 2), u.slice(2, 4)];
    c.history.push({ fen: r.fen, last: c.last, san: r.san });
    c.moves++;
    c.arrows = [];
    c.state = 'wait';
    renderLesson();
    ctx.render();
    try {
      const inf = info(r.fen);
      if (inf.outcome?.kind === 'checkmate') return success();
      if (inf.outcome?.kind === 'stalemate') return slipped('Stalemate! The enemy king has no legal move but isn\'t in check, so it\'s a draw.', before);
      const tb = await tablebase(r.fen);
      if (L.cur !== c) return;
      if (!tb) { c.state = 'user'; return setMsg('Couldn\'t reach the endgame tablebase. Take the move back and try again.', 'bad'); }
      if (!holds(l, tb.category)) {
        const why = l.goal === 'win'
          ? (tb.category === 'win' ? `${r.san} loses!` : tb.category === 'blessed-loss' ? `${r.san} still wins on the board, but not within the 50-move rule.` : `${r.san} lets the win slip: with best defence it's a draw now.`)
          : `${r.san} loses: with best play ${colorName(l.side === 'w' ? 'b' : 'w')} now wins.`;
        return slipped(why, before);
      }
      if (l.done === 'promote' && u.length === 5) return success();
      if (l.done === 'capture' && pawns(r.fen) === 0) return success();
      if (l.goal === 'draw' && drawnForGood(r.fen)) return success();
      const reply = tb.moves?.[0];
      if (!reply) return success();
      await new Promise((res) => setTimeout(res, 280));
      if (L.cur !== c) return;
      const rr = ctx.apply(c.fen, reply.uci);
      if (!rr.ok) throw new Error('bad tablebase move');
      c.fen = rr.fen;
      c.last = [reply.uci.slice(0, 2), reply.uci.slice(2, 4)];
      c.history.push({ fen: rr.fen, last: c.last, san: rr.san });
      const inf2 = info(rr.fen);
      if (l.goal === 'draw') {
        if (drawnForGood(rr.fen) || inf2.outcome) return success();
        if (c.moves >= (l.hold || 15)) return success();
        c.state = 'user';
        return setMsg(`Still a draw. ${rr.san} came back. Held ${c.moves} of ${l.hold || 15} moves.`, 'good');
      }
      if (l.done === 'capture' && pawns(rr.fen) === 0) return success();
      c.state = 'user';
      setMsg(`Good. ${rr.san}${c.par ? ` · move ${c.moves + 1}; best play mates in ${c.par}` : ''}.`, 'good');
    } catch (err) {
      if (L.cur !== c) return;
      c.state = 'user';
      setMsg('Something went wrong: ' + esc(err?.message || err), 'bad');
    } finally {
      c.busy = false;
    }
  }

  function drawnForGood(fen) {
    const inf = info(fen);
    if (inf.outcome) return true;
    if (pawns(fen) > 0) return false;
    const pl = fen.split(' ')[0];
    const val = (re) => (pl.match(re) || []).reduce((a, ch) => a + ({ q: 9, r: 5, b: 3, n: 3 }[ch.toLowerCase()] || 0), 0);
    return pieces(fen) <= 3 || val(/[QRBN]/g) === val(/[qrbn]/g);
  }

  async function slipped(why, before) {
    const c = L.cur;
    c.slips++;
    c.state = 'slipped';
    const tb = await tablebase(before);
    if (L.cur !== c) return;
    let keep = '';
    if (tb?.moves?.length) {
      const good = tb.moves.filter((m) => holds(c.l, m.category)).slice(0, 4);
      if (good.length) {
        keep = ` ${good.length === 1 ? 'The move that kept it' : 'Moves that kept it'}: ${good.map((m) => `<b>${esc(m.san)}</b>`).join(', ')}.`;
        c.arrows = [{ from: good[0].uci.slice(0, 2), to: good[0].uci.slice(2, 4), cls: 'a-hint', opacity: 0.75 }];
      }
    }
    setMsg(esc(why) + keep + ' Take the move back and try again.', 'bad');
  }

  function success() {
    const c = L.cur;
    c.state = 'done';
    const l = c.l;
    const n = c.slips || c.hints ? 1 : c.par && c.moves > c.par + 3 ? 2 : 3;
    const prev = lessonProgress()[l.id] || {};
    setLessonProgress(l.id, { done: true, stars: Math.max(prev.stars || 0, n) });
    logActivity('lessons');
    let msg;
    if (l.goal === 'draw') msg = 'Draw held!';
    else if (l.done === 'mate') msg = `Checkmate in ${c.moves} move${c.moves === 1 ? '' : 's'}${c.par ? ` (best play: ${c.par})` : ''}.`;
    else if (l.done === 'promote') msg = 'The pawn queens, and the tablebase says it\'s a win.';
    else msg = 'The pawn is gone and the win is clear.';
    setMsg(`${msg} <span class="stars">${stars(n)}</span>${c.slips ? ` · ${c.slips} take-back${c.slips > 1 ? 's' : ''}` : ''}${c.hints ? ` · ${c.hints} hint${c.hints > 1 ? 's' : ''}` : ''}`, 'good');
  }

  function takeBack() {
    const c = L.cur;
    if (!c || c.busy || c.history.length < 2) return;
    const userTurn = c.l.side;
    do { c.history.pop(); } while (c.history.length > 1 && sideToMove(c.history[c.history.length - 1].fen) !== userTurn);
    const h = c.history[c.history.length - 1];
    c.fen = h.fen;
    c.last = h.last;
    c.moves = Math.max(0, c.moves - 1);
    c.arrows = [];
    c.state = 'user';
    setMsg('Your move.', '');
  }

  async function hintMove() {
    const c = L.cur;
    if (!c || c.state !== 'user' || c.busy) return;
    const tb = await tablebase(c.fen);
    if (L.cur !== c || !tb?.moves?.length) return;
    const m = tb.moves[0];
    c.hints++;
    c.arrows = [{ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), cls: 'a-hint' }];
    setMsg(`The tablebase plays ${esc(m.san)}.`, 'muted');
  }

  const sideToMove = (fen) => (fen.split(' ')[1] === 'b' ? 'b' : 'w');

  function renderLesson() {
    const c = L.cur;
    const box = $('lessonBox');
    if (!c) { box.innerHTML = ''; return; }
    if (c.pattern) {
      const l = c.l;
      const p = lessonProgress()[l.id];
      box.innerHTML = `<div class="ls-head"><button data-ls="list">← Train</button><h3>${esc(l.title)}</h3></div>
        <p>${esc(l.about)}</p>
        <p class="field-note">Ten puzzles with the theme “${esc(l.title)}” from lichess's database, a little below your puzzle rating. They don't change your rating.${p?.best != null ? ` Best so far: ${p.best} of ${p.of || 10}.` : ''}</p>
        <div class="row"><button class="primary" data-ls="drill">Start the puzzles</button></div>`;
      return;
    }
    const l = c.l;
    const goal = l.goal === 'draw' ? `Hold the draw for ${l.hold || 15} moves` : l.done === 'mate' ? `Checkmate${c.par ? `; best play takes ${c.par} moves` : ''}` : l.done === 'promote' ? 'Queen the pawn' : 'Win the pawn';
    const acts = [];
    if (c.history.length > 1 && c.state !== 'wait') acts.push(['back', 'Take back']);
    if (c.state === 'user') acts.push(['hint', 'Hint']);
    acts.push(['restart', 'Restart']);
    box.innerHTML = `<div class="ls-head"><button data-ls="list">← Train</button><h3>${esc(l.title)}</h3><span class="tag">${esc(l.level)}</span></div>
      <p>${esc(l.about)}</p>
      <ul class="ls-tips">${l.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      <p class="ls-goal"><b>Goal:</b> ${esc(goal)}. You're ${colorName(l.side)}.</p>
      <p class="pz-say ${c.cls ? 'msg ' + c.cls : ''}" aria-live="polite">${c.state === 'loading' ? 'Asking the tablebase…' : c.msg}</p>
      <div class="row">${acts.map(([a, t]) => `<button data-ls="${a}">${t}</button>`).join('')}</div>
      <p class="field-note">Moves ${c.moves}${c.slips ? ` · take-backs ${c.slips}` : ''}${c.hints ? ` · hints ${c.hints}` : ''}</p>`;
  }

  function renderBoard() {
    if (SUB[L.mode]) { SUB[L.mode].renderBoard(); return; }
    const c = L.cur;
    board.setBadges([]);
    if (!c || c.pattern) {
      board.mode = 'view';
      board.setLegal(null);
      board.setMarks({});
      board.setArrows([]);
      const fen = c?.pattern ? ctx.startFen : (c?.l?.fen || ctx.startFen);
      board.setFen(fen, {});
      ctx.status('Train');
      return;
    }
    const inf = info(c.fen);
    board.mode = 'play';
    board.setMarks({});
    board.setFen(c.fen, { lastMove: c.last, check: inf.check });
    board.setArrows(c.arrows || []);
    board.setLegal(c.state === 'user' ? { color: c.l.side, dests: ctx.destsOf(inf), onMove } : null);
    ctx.status(c.state === 'done' ? 'Lesson complete' : c.state === 'user' ? 'Your move' : c.state === 'slipped' ? 'Take it back?' : 'The tablebase is thinking…');
  }

  function onClick(e) {
    if (e.target.closest('[data-ls="list"]')) { backToList(); return; }
    const plan = e.target.closest('[data-plan]');
    if (plan) { goPlan(plan.dataset.plan); return; }
    const dr = e.target.closest('[data-drill]');
    if (dr) { openSub('drill', dr.dataset.drill); return; }
    const sub = e.target.closest('[data-sub]');
    if (sub && !e.target.closest('[data-subpane]')) { openSub(sub.dataset.sub, sub.dataset.v || null); return; }
    if (SUB[L.mode] && SUB[L.mode].onClick(e)) return;
    const pick = e.target.closest('[data-lesson]');
    if (pick) {
      const id = pick.dataset.lesson;
      const l = ENDGAMES.find((x) => x.id === id);
      if (l) { startEndgame(l); return; }
      const p = PATTERNS.find((x) => x.id === id);
      if (p) { closeSub(); L.mode = 'pattern'; L.cur = { l: p, pattern: true }; ctx.setOrientation('white'); show('lesson'); renderLesson(); ctx.render(); }
      return;
    }
    const b = e.target.closest('[data-ls]');
    if (!b) return;
    const act = b.dataset.ls;
    if (act === 'list') backToList();
    else if (act === 'restart' && L.cur && !L.cur.pattern) startEndgame(L.cur.l);
    else if (act === 'back') takeBack();
    else if (act === 'hint') hintMove();
    else if (act === 'drill' && L.cur?.pattern) ctx.startDrill({ id: L.cur.l.id, theme: L.cur.l.theme, count: 10, title: L.cur.l.title });
  }

  function goPlan(go) {
    const [what, arg] = go.split(':');
    if (what === 'mistakes') ctx.gotoMistakes();
    else if (what === 'puzzles') ctx.setTab('puzzles');
    else if (what === 'theme') { const p = PATTERNS.find((x) => x.theme === arg); ctx.startDrill({ id: p?.id || 'p-' + arg, theme: arg, count: 10, title: p?.title || themeName(arg) }); }
    else if (what === 'drill') openSub('drill', arg);
    else if (what === 'endgame') { const l = ENDGAMES.find((x) => x.id === arg); if (l) startEndgame(l); }
    else if (what === 'review') ctx.reviewLoaded();
  }

  function onShow() {
    if (L.mode === 'list') { renderList(); show('list'); }
    else if (SUB[L.mode]) SUB[L.mode].render();
    else renderLesson();
  }

  function nav(where) { return L.mode === 'drill' ? drills.nav(where) : false; }

  function bind() {
    $('lessonList').addEventListener('click', onClick);
    $('lessonBox').addEventListener('click', onClick);
    $('lessonBox').addEventListener('keydown', (e) => { if (L.mode === 'drill') drills.onKey(e); });
  }

  return { bind, onShow, renderBoard, nav, state: L, openSub, drills, openings };
}
