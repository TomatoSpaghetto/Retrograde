import {
  THEMES, MATE_THEMES, themeInfo, themeName, fetchPuzzles, puzzleState, recordResult, markSeen, wasSeen,
  dueCards, reviewCard, removeCard, setLessonProgress, PuzzleError,
} from './puzzles.js';
import { compareMove, chances } from './judge.js';
import { winPercent } from './accuracy.js';
import { logActivity } from './plan.js';
import { mateName } from './mates.js';

const WOOD_KEY = 'retrograde.wood.v1';
function woodLoad() { try { return JSON.parse(localStorage.getItem(WOOD_KEY) || 'null'); } catch { return null; } }
function woodSave(w) { try { localStorage.setItem(WOOD_KEY, JSON.stringify(w)); } catch {} }

const DIFFICULTY = [['-600', 'Easiest'], ['-300', 'Easier'], ['0', 'Normal'], ['300', 'Harder'], ['600', 'Hardest']];
const sideOf = (fen) => (fen.split(' ')[1] === 'b' ? 'b' : 'w');
const other = (c) => (c === 'w' ? 'b' : 'w');
const colorName = (c) => (c === 'b' ? 'Black' : 'White');
const fmt = (n) => Number(n).toLocaleString('en-US');

export function createTrainer(ctx) {
  const { $, esc, board, info } = ctx;
  const T = {
    mode: 'rated', theme: null, difficulty: +ctx.store.get('pzDifficulty', 0) || 0,
    queue: [], queueKey: null, fetching: null, error: null,
    cur: null, rush: null, drill: null, strip: [], rushMinutes: ctx.store.get('rushMinutes', 3),
    streak: null, wood: woodLoad(), woodSize: ctx.store.get('woodSize', 100),
    anyway: false,
  };

  const rating = () => puzzleState().rating;
  const target = () => Math.max(400, Math.min(3000, Math.round(rating().r + (T.drill ? -200 : T.difficulty))));

  function queueKey() { return `${T.mode}|${T.mode === 'theme' ? T.theme : ''}`; }

  async function fill({ width = 80, at = target() } = {}) {
    const key = queueKey();
    if (T.queueKey !== key) { T.queue = []; T.queueKey = key; }
    if (T.fetching && T.fetchingKey === key) return T.fetching;
    const p = (async () => {
      let w = width;
      for (let tries = 0; tries < 3; tries++) {
        const batch = await fetchPuzzles({ min: at - w, max: at + w, theme: T.mode === 'theme' ? T.theme : null, parse: ctx.parseMoves });
        const fresh = batch.filter((x) => !wasSeen(x.id) && !T.queue.some((q) => q.id === x.id));
        if (T.queueKey !== key) return;
        T.queue.push(...fresh);
        if (fresh.length) return;
        w *= 2;
      }
    })();
    T.fetching = p;
    T.fetchingKey = key;
    try { await p; } finally { if (T.fetching === p) { T.fetching = null; T.fetchingKey = null; } }
  }

  async function nextLichess() {
    if (!T.queue.length || T.queueKey !== queueKey()) await fill();
    let p = T.queue.shift();
    const reach = T.mode === 'theme' ? 500 : 350;
    while (p && Math.abs(p.rating - target()) > reach && T.queue.length) p = T.queue.shift();
    if (T.queue.length < 4) fill().catch(() => {});
    return p || null;
  }

  async function next() {
    const gen = (T.nextGen = (T.nextGen || 0) + 1);
    T.cur = null;
    T.error = null;
    if (T.mode === 'mistakes') {
      const due = dueCards();
      if (due.length) { beginCard(due[0]); return; }
      if (T.anyway) {
        if (!T.anywayList) T.anywayList = puzzleState().cards.map((c) => c.id).sort(() => Math.random() - 0.5);
        for (let id = T.anywayList.shift(); id; id = T.anywayList.shift()) {
          const card = puzzleState().cards.find((c) => c.id === id);
          if (card) { beginCard(card); return; }
        }
      }
      T.anyway = false;
      T.anywayList = null;
      renderPane();
      ctx.render();
      return;
    }
    if (T.mode === 'wood') { nextWood(); return; }
    const mode = T.mode;
    T.loading = true;
    say('Finding a puzzle…', 'muted');
    setActions([]);
    $('pzTitle').textContent = '';
    $('pzMeta').textContent = '';
    renderPane();
    try {
      const p = mode === 'rush' ? await nextRush() : mode === 'streak' ? await nextStreak() : await nextLichess();
      if (T.mode !== mode || gen !== T.nextGen) return;
      if (!p) throw new PuzzleError('No puzzles came back. Try again.');
      if (mode === 'rush' && !T.rush?.running) return;
      if (mode === 'streak' && !T.streak?.running) return;
      begin(p);
    } catch (err) {
      if (err?.name === 'AbortError' || T.mode !== mode || gen !== T.nextGen) return;
      T.error = err;
      say(esc(err.message || String(err)), 'bad');
      setActions([['retry', 'Try again']]);
    } finally {
      if (T.mode === mode && gen === T.nextGen) { T.loading = false; renderPane(); }
    }
  }

  function begin(p) {
    const solver = other(sideOf(p.fen));
    T.cur = {
      p, kind: 'lichess', fen: p.fen, k: 0, solver, stage: 'opp', failed: false, hints: 0, done: false,
      rated: T.mode === 'rated' || (T.mode === 'theme' && !T.drill), line: [{ fen: p.fen, last: null }], view: null,
      marks: {}, arrows: [], badges: [], last: null, delta: null, alt: false, t0: performance.now(),
    };
    if (T.rush) T.rush.waiting = false;
    ctx.setOrientation(solver === 'w' ? 'white' : 'black');
    say(`${colorName(solver)} to play, after the opponent's move…`, 'muted');
    setActions([]);
    renderPane();
    ctx.render();
    const cur = T.cur;
    setTimeout(() => { if (T.cur === cur) playOpponent(); }, 450);
  }

  function beginCard(card) {
    T.cur = {
      p: card, kind: 'mistake', fen: card.fen, k: 0, solver: sideOf(card.fen), stage: 'user', failed: false, hints: 0, done: false,
      rated: false, line: [{ fen: card.fen, last: card.last ? [card.last.slice(0, 2), card.last.slice(2, 4)] : null }], view: null,
      marks: {}, arrows: [], badges: [], last: card.last ? [card.last.slice(0, 2), card.last.slice(2, 4)] : null, delta: null,
    };
    ctx.setOrientation(T.cur.solver === 'w' ? 'white' : 'black');
    $('pzBox').hidden = false;
    say(`From your game: find a better move for ${colorName(T.cur.solver)} than ${esc(card.played)}.`, '');
    setActions([['hint', 'Hint'], ['solution', 'Show the answer']]);
    renderPane();
    ctx.render();
  }

  function play(u) {
    const cur = T.cur;
    const r = ctx.apply(cur.fen, u);
    if (!r.ok) return null;
    cur.fen = r.fen;
    cur.last = [u.slice(0, 2), u.slice(2, 4)];
    cur.line.push({ fen: r.fen, last: cur.last, san: r.san });
    return r;
  }

  function playOpponent() {
    const cur = T.cur;
    const u = cur.p.moves[cur.k];
    if (!u || !play(u)) { say('This puzzle has a move that isn\'t legal here. Skipping it.', 'bad'); setTimeout(next, 900); return; }
    cur.k++;
    cur.stage = 'user';
    cur.badges = [];
    cur.marks = {};
    if (cur.k === 1) {
      say(`Your turn: find the best move for ${colorName(cur.solver)}.`, '');
      setActions(T.mode === 'rush' ? [['skip', 'Skip']] : T.mode === 'streak' ? (T.streak?.skipUsed ? [] : [['skip', 'Skip (once)']]) : [['hint', 'Hint'], ['solution', 'View the solution']]);
    } else say('Best move! Keep going…', 'good');
    renderPane();
    ctx.render();
  }

  async function userMove(u) {
    const cur = T.cur;
    if (!cur || cur.stage !== 'user' || cur.done) return;
    if (cur.kind === 'mistake') return cardMove(u);
    const expected = cur.p.moves[cur.k];
    const before = cur.fen;
    const r = ctx.apply(before, u);
    if (!r.ok) return;
    const mates = info(r.fen).outcome?.kind === 'checkmate';
    if (u === expected || mates) {
      play(u);
      cur.k++;
      cur.badges = [{ sq: u.slice(2, 4), text: '✓', cls: 'b-right' }];
      cur.marks = {};
      cur.arrows = [];
      if (cur.k >= cur.p.moves.length || mates) return finish(true);
      cur.stage = 'opp';
      say('Best move! Keep going…', 'good');
      renderPane();
      ctx.render();
      setTimeout(() => { if (T.cur === cur) playOpponent(); }, 420);
      return;
    }
    cur.stage = 'check';
    showTried(cur, r, u);
    if (T.mode !== 'rush') {
      say('Checking your move…', 'muted');
      try {
        const exp = ctx.apply(before, expected);
        const nodes = 120000;
        const best = await compareMove({ after: exp.fen, overAfter: info(exp.fen).outcome, best: { cp: 0 }, nodes });
        const alt = await compareMove({ after: r.fen, overAfter: info(r.fen).outcome, best: best.score, nodes });
        if (T.cur !== cur || cur.done || cur.stage !== 'check') return;
        if (chances(alt.score) >= 0.75 && alt.drop < 0.05) {
          say(`${esc(r.san)} works too, but there's a stronger move. Try again.`, 'warn');
          return takeBack(cur, u, 'b-alt', '!');
        }
      } catch {}
      if (T.cur !== cur || cur.done || cur.stage !== 'check') return;
    }
    wrong(cur, u, r.san);
  }

  function showTried(cur, r, u) {
    cur.tried = { fen: r.fen, last: [u.slice(0, 2), u.slice(2, 4)] };
    cur.badges = [];
    ctx.render();
  }

  function takeBack(cur, u, cls, text) {
    cur.badges = [{ sq: u.slice(2, 4), text, cls }];
    ctx.render();
    setTimeout(() => {
      if (T.cur !== cur) return;
      cur.tried = null;
      cur.badges = [];
      cur.stage = 'user';
      ctx.render();
    }, 750);
  }

  function wrong(cur, u, san) {
    if (T.mode === 'streak') {
      pushStrip(false, cur.p);
      cur.done = true;
      cur.stage = 'done';
      cur.badges = [{ sq: u.slice(2, 4), text: '✗', cls: 'b-wrong' }];
      markSeen(cur.p.id);
      logActivity('puzzles');
      endStreak(`${san} isn't it.`);
      return;
    }
    if (T.mode === 'wood' && !cur.failed) woodResult(cur, false);
    if (T.mode === 'rush') {
      T.rush.strikes++;
      pushStrip(false, cur.p);
      cur.done = true;
      cur.badges = [{ sq: u.slice(2, 4), text: '✗', cls: 'b-wrong' }];
      renderPane();
      ctx.render();
      setTimeout(() => { if (T.cur === cur && T.mode === 'rush' && T.rush?.running) { if (T.rush.strikes >= 3) endRush(); else next(); } }, 650);
      return;
    }
    if (!cur.failed) {
      cur.failed = true;
      if (cur.rated) cur.delta = recordResult(cur.p, false);
      pushStrip(false, cur.p);
      markSeen(cur.p.id);
      drillResult(false);
    }
    say(`${esc(san)} isn't it. Try again, or view the solution.`, 'bad');
    renderPane();
    takeBack(cur, u, 'b-wrong', '✗');
  }

  async function cardMove(u) {
    const cur = T.cur, card = cur.p;
    const r = ctx.apply(cur.fen, u);
    if (!r.ok) return;
    let right = card.good?.includes(u) || info(r.fen).outcome?.kind === 'checkmate';
    let note = '';
    cur.stage = 'check';
    showTried(cur, r, u);
    if (!right && u !== card.playedUci) {
      say('Checking your move…', 'muted');
      try {
        const c = await compareMove({ after: r.fen, overAfter: info(r.fen).outcome, best: card.bestScore, nodes: 200000 });
        if (T.cur !== cur || cur.done) return;
        right = c.drop < 0.06;
        note = right ? ` Stockfish rates it about as highly as ${esc(card.bestSan)}.` : ` It leaves ${colorName(cur.solver)} ${Math.round(winPercent(c.score))}% winning chances.`;
      } catch { note = ''; }
    }
    if (T.cur !== cur || cur.done) return;
    cur.tried = null;
    if (right) {
      play(u);
      cur.badges = [{ sq: u.slice(2, 4), text: '✓', cls: 'b-right' }];
      reviewCard(card.id, !cur.hints);
      if (cur.hints) note += ' You used a hint, so it comes back soon.';
      logActivity('mistakes');
      pushStrip(true, card);
      cur.done = true;
      cur.stage = 'done';
      say(`Right: ${esc(r.san)}.${note}`, 'good');
    } else {
      reviewCard(card.id, false);
      logActivity('mistakes');
      pushStrip(false, card);
      cur.done = true;
      cur.stage = 'done';
      cur.badges = [];
      cur.arrows = [{ from: u.slice(0, 2), to: u.slice(2, 4), cls: 'a-main', opacity: 0.7 }];
      if (card.best) cur.arrows.push({ from: card.best.slice(0, 2), to: card.best.slice(2, 4), cls: 'a-hint' });
      say(`${u === card.playedUci ? 'That\'s the move from the game.' : `Not ${esc(r.san)}.${note}`} The move was <b>${esc(card.bestSan)}</b>. It will come back soon.`, 'bad');
    }
    afterCard();
  }

  function afterCard() {
    const due = dueCards().length;
    const more = T.anyway && T.anywayList?.length;
    setActions([['next', due ? `Next (${due} due)` : more ? 'Next' : 'Done'], ['analyse', 'Analyse in Play'], ['remove', 'Remove this one']]);
    renderPane();
    ctx.render();
  }

  function mateNote(fen) {
    if (info(fen).outcome?.kind !== 'checkmate') return '';
    const m = mateName(fen);
    return m ? ` That's ${m.phrase}.` : '';
  }

  function finish(solved) {
    const cur = T.cur;
    cur.done = true;
    cur.stage = 'done';
    logActivity('puzzles');
    if (T.mode === 'streak') {
      T.streak.score++;
      pushStrip(true, cur.p);
      markSeen(cur.p.id);
      renderPane();
      ctx.render();
      setTimeout(() => { if (T.cur === cur && T.streak?.running) next(); }, 450);
      return;
    }
    if (T.mode === 'wood') {
      if (!cur.failed) woodResult(cur, !cur.hints);
      say((cur.failed ? 'Solved, though not at the first try.' : cur.hints ? 'Solved with a hint.' : 'Solved!') + mateNote(cur.fen), cur.failed || cur.hints ? 'warn' : 'good');
      setActions([['next', 'Next']]);
      renderPane();
      ctx.render();
      if (!cur.failed && !cur.hints) setTimeout(() => { if (T.cur === cur && T.mode === 'wood') next(); }, 600);
      return;
    }
    if (T.mode === 'rush') {
      T.rush.score++;
      pushStrip(true, cur.p);
      renderPane();
      ctx.render();
      setTimeout(() => { if (T.cur === cur && T.rush?.running) next(); }, 350);
      return;
    }
    if (!cur.failed) {
      if (cur.rated) cur.delta = recordResult(cur.p, solved && !cur.hints);
      pushStrip(solved && !cur.hints, cur.p);
      markSeen(cur.p.id);
      drillResult(solved && !cur.hints);
    }
    const msg = cur.failed ? 'Solved, though not at the first try.' : cur.hints ? 'Solved with a hint.' : 'Solved!';
    say(`${msg}${mateNote(cur.fen)}${cur.delta != null ? ` ${ratingChange(cur.delta)}` : ''}`, cur.failed || cur.hints ? 'warn' : 'good');
    afterPuzzle();
  }

  function ratingChange(d) {
    const r = Math.round(rating().r);
    const sign = d >= 0 ? '+' : '−';
    return `Puzzle rating ${sign}${Math.abs(Math.round(d))} → ${r}.`;
  }

  function afterPuzzle() {
    const cur = T.cur;
    const acts = [['next', T.drill && T.drill.tried >= T.drill.count ? 'Back to the lesson' : 'Next puzzle'], ['analyse', 'Analyse in Play']];
    if (cur.p.id) acts.push(['lichess', 'On lichess']);
    setActions(acts);
    renderPane();
    ctx.render();
  }

  function hint() {
    const cur = T.cur;
    if (!cur || cur.done || cur.stage !== 'user') return;
    const u = cur.kind === 'mistake' ? cur.p.best : cur.p.moves[cur.k];
    if (!u) return;
    cur.hints++;
    if (cur.hints === 1) {
      cur.marks = { [u.slice(0, 2)]: 'hint' };
      say(cur.rated ? 'This piece moves. (A hint counts as a miss for your rating.)' : 'This piece moves.', 'muted');
    } else {
      cur.arrows = [{ from: u.slice(0, 2), to: u.slice(2, 4), cls: 'a-hint' }];
      say('Play the arrow.', 'muted');
    }
    ctx.render();
  }

  function showSolution() {
    const cur = T.cur;
    const streakOver = T.mode === 'streak' && !T.streak?.running && cur && !cur.revealed;
    if (!cur || (cur.done && !streakOver)) return;
    cur.revealed = true;
    if (cur.kind === 'mistake') {
      reviewCard(cur.p.id, false);
      pushStrip(false, cur.p);
      cur.done = true;
      cur.stage = 'done';
      cur.arrows = [{ from: cur.p.best.slice(0, 2), to: cur.p.best.slice(2, 4), cls: 'a-hint' }];
      say(`The move was <b>${esc(cur.p.bestSan)}</b>. It will come back soon.`, '');
      afterCard();
      return;
    }
    if (!cur.failed) {
      cur.failed = true;
      if (cur.rated) cur.delta = recordResult(cur.p, false);
      pushStrip(false, cur.p);
      markSeen(cur.p.id);
      drillResult(false);
      if (T.mode === 'wood') woodResult(cur, false);
    }
    cur.done = true;
    cur.stage = 'done';
    cur.marks = {};
    cur.arrows = [];
    cur.tried = null;
    const step = () => {
      if (T.cur !== cur) return;
      const u = cur.p.moves[cur.k];
      if (!u) {
        say(`The solution is on the board.${cur.delta != null ? ' ' + ratingChange(cur.delta) : ''}`, '');
        afterPuzzle();
        return;
      }
      play(u);
      cur.k++;
      ctx.render();
      setTimeout(step, 650);
    };
    say('The solution…', 'muted');
    setActions([]);
    step();
  }

  function pushStrip(ok, p) {
    T.strip.push({ ok, rating: p.rating || null });
    T.strip = T.strip.slice(-20);
  }

  function startRush() {
    clearInterval(T.rush?.timer);
    T.rush = { running: true, score: 0, strikes: 0, ms: T.rushMinutes * 60000, used: 0, since: null, waiting: true, queue: [], fetching: null, timer: null };
    T.strip = [];
    T.rush.timer = setInterval(rushTick, 200);
    next();
  }

  function rushTarget() { return Math.min(2900, 600 + T.rush.score * 55); }

  async function nextRush() {
    const R = T.rush;
    R.waiting = true;
    if (R.since != null) { R.used += performance.now() - R.since; R.since = null; }
    const want = rushTarget();
    R.queue = R.queue.filter((p) => Math.abs(p.rating - want) < 150);
    R.used_ids = R.used_ids || new Set();
    const usable = (x) => !wasSeen(x.id) && !R.used_ids.has(x.id) && !R.queue.some((q) => q.id === x.id);
    if (!R.queue.length) {
      const batch = await fetchPuzzles({ min: want - 60, max: want + 60, parse: ctx.parseMoves });
      for (const x of batch) if (usable(x)) R.queue.push(x);
      if (!R.queue.length) for (const x of batch) if (!R.used_ids.has(x.id) && !R.queue.some((q) => q.id === x.id)) R.queue.push(x);
    }
    if (R.queue.length < 3 && !R.fetching) {
      const ahead = want + 200;
      R.fetching = fetchPuzzles({ min: ahead - 60, max: ahead + 60, parse: ctx.parseMoves }).then((b) => { for (const x of b) if (usable(x)) R.queue.push(x); }).catch(() => {}).finally(() => { R.fetching = null; });
    }
    const p = R.queue.shift() || null;
    if (p) { R.used_ids.add(p.id); markSeen(p.id); }
    R.since = performance.now();
    return p;
  }

  function rushLeft() {
    const R = T.rush;
    if (!R) return 0;
    const used = R.used + (R.since != null && !R.waiting ? performance.now() - R.since : 0);
    return Math.max(0, R.ms - used);
  }

  function rushTick() {
    if (!T.rush?.running) return;
    const left = rushLeft();
    const el = $('pzClock');
    if (el) {
      el.textContent = `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
      el.classList.toggle('low', left < 20000);
    }
    if (left <= 0) endRush();
  }

  function endRush() {
    const R = T.rush;
    if (!R?.running) return;
    R.running = false;
    clearInterval(R.timer);
    const best = Math.max(R.score, ctx.store.get('rushBest' + T.rushMinutes, 0));
    ctx.store.set('rushBest' + T.rushMinutes, best);
    if (T.cur) { T.cur.done = true; T.cur.stage = 'done'; }
    say(`Time's up${R.strikes >= 3 ? ' (three misses)' : ''}. You solved <b>${R.score}</b> puzzle${R.score === 1 ? '' : 's'}. Best in ${T.rushMinutes} minutes: ${best}.`, 'good');
    setActions([['rush', 'Play again'], ['analyse', 'Analyse the last one']]);
    renderPane();
    ctx.render();
  }

  function startStreak() {
    T.streak = { running: true, score: 0, skipUsed: false, queue: [] };
    T.strip = [];
    next();
  }
  const streakTarget = () => Math.min(2800, 800 + T.streak.score * 60);
  async function nextStreak() {
    const S = T.streak;
    const want = streakTarget();
    S.queue = S.queue.filter((p) => Math.abs(p.rating - want) < 120 && !wasSeen(p.id));
    if (!S.queue.length) S.queue.push(...(await fetchPuzzles({ min: want - 50, max: want + 50, parse: ctx.parseMoves })).filter((x) => !wasSeen(x.id)));
    return S.queue.shift() || null;
  }
  function endStreak(why = '') {
    const S = T.streak;
    if (!S?.running) return;
    S.running = false;
    const best = Math.max(S.score, ctx.store.get('streakBest', 0));
    ctx.store.set('streakBest', best);
    say(`${why} Streak over: <b>${S.score}</b> in a row. Best: ${best}.`, 'warn');
    setActions([['streak', 'New streak'], ['solution', 'See the answer'], ['analyse', 'Analyse in Play']]);
    if (T.cur) { T.cur.done = true; T.cur.stage = 'done'; T.cur.failed = true; }
    renderPane();
    ctx.render();
  }

  async function buildWood(size) {
    if (T.woodBuilding) return;
    const token = (T.woodBuilding = {});
    const live = () => T.woodBuilding === token && T.mode === 'wood';
    T.loading = true;
    $('pzBox').hidden = false;
    say(`Putting together ${size} puzzles…`, 'muted');
    setActions([]);
    renderPane();
    const target = Math.max(600, Math.round(rating().r - 250));
    const set = [];
    const ids = new Set();
    try {
      const angles = [null, 'short', 'middlegame', 'fork', 'endgame', 'advantage', 'mateIn2', 'pin', 'crushing', 'hangingPiece', 'discoveredAttack', 'kingsideAttack', 'skewer', 'sacrifice', 'deflection', 'long', 'mateIn1', 'defensiveMove', 'trappedPiece', 'attraction', 'quietMove', 'backRankMate', 'opening', 'mateIn3', 'equality', 'master'];
      for (let k = 0; set.length < size && k < angles.length; k++) {
        let batch;
        try { batch = await fetchPuzzles({ min: target - 100, max: target + 100, theme: angles[k], parse: ctx.parseMoves }); } catch (err) { if (!set.length && k >= 2) throw err; continue; }
        if (!live()) break;
        for (const p of batch) {
          if (ids.has(p.id) || set.length >= size || Math.abs(p.rating - target) > 200) continue;
          ids.add(p.id);
          set.push({ id: p.id, fen: p.fen, moves: p.moves, rating: p.rating, rd: p.rd, themes: p.themes, game: p.game, kind: 'lichess', plays: p.plays, openings: [] });
        }
        if (live()) say(`Putting together ${size} puzzles… ${set.length}`, 'muted');
      }
    } catch (err) {
      if (T.woodBuilding === token) T.woodBuilding = null;
      if (!live()) { if (T.mode === 'wood' && !T.loading) renderPane(); return; }
      T.loading = false;
      say(esc(err.message), 'bad');
      setActions([['woodnew', 'Try again']]);
      renderPane();
      return;
    }
    const mine = live();
    if (T.woodBuilding === token) T.woodBuilding = null;
    if (!mine || !set.length) {
      if (mine) { T.loading = false; say('No puzzles came back. Try again.', 'bad'); setActions([['woodnew', 'Try again']]); renderPane(); } else if (T.mode === 'wood' && !T.loading) renderPane();
      return;
    }
    T.loading = false;
    T.wood = { set, size: set.length, rating: target, cycles: [{ started: Date.now(), ms: 0, right: 0, done: 0 }], pos: 0 };
    woodSave(T.wood);
    nextWood();
  }
  function nextWood() {
    const W = T.wood;
    if (!W) { T.cur = null; renderPane(); ctx.render(); return; }
    const cyc = W.cycles[W.cycles.length - 1];
    if (W.pos >= W.set.length) {
      cyc.finished = Date.now();
      woodSave(W);
      T.cur = null;
      renderPane();
      ctx.render();
      return;
    }
    $('pzBox').hidden = false;
    begin({ ...W.set[W.pos], rd: W.set[W.pos].rd || 80 });
  }
  function woodResult(cur, right) {
    const W = T.wood;
    if (!W) return;
    const cyc = W.cycles[W.cycles.length - 1];
    cyc.done++;
    if (right) cyc.right++;
    cyc.ms += Math.min(300000, performance.now() - (cur.t0 || performance.now()));
    W.pos++;
    woodSave(W);
  }
  const mmss = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  function drillResult(ok) {
    const d = T.drill;
    if (!d) return;
    d.tried++;
    if (ok) d.solved++;
    if (d.tried >= d.count) {
      logActivity('patterns');
      const prev = ctx.lessonProgress()[d.id] || {};
      setLessonProgress(d.id, { done: true, best: Math.max(prev.best || 0, d.solved), of: d.count });
    }
  }

  function startDrill({ id, theme, count = 10, title }) {
    T.mode = 'theme';
    T.theme = theme;
    T.drill = { id, theme, count, title, tried: 0, solved: 0 };
    T.strip = [];
    ctx.setSeg('pzMode', 'mode', 'theme');
    ctx.setTab('puzzles');
    if (!T.loading) next();
  }

  function say(html, cls) {
    const el = $('pzSay');
    el.className = 'pz-say ' + (cls ? 'msg ' + cls : '');
    el.innerHTML = html;
  }

  function setActions(list) {
    $('pzActions').innerHTML = list.map(([act, label]) => `<button data-pz="${act}"${act === 'next' || act === 'rush' ? ' class="primary"' : ''}>${esc(label)}</button>`).join('');
  }

  function renderPane() {
    const intro = $('pzIntro');
    const st = puzzleState();
    const r = st.rating;
    const prov = r.rd > 110;
    if (T.mode === 'rated' || (T.mode === 'theme' && !T.drill)) {
      const diff = `<div class="seg" id="pzDiff" aria-label="Difficulty">${DIFFICULTY.map(([v, l]) => `<button data-diff="${v}" aria-pressed="${+v === T.difficulty}">${l}</button>`).join('')}</div>`;
      const head = `<div class="pz-rating"><span class="big">${Math.round(r.r)}</span><span class="muted small">puzzle rating${prov ? ' (provisional: settles after a few dozen puzzles)' : ` ± ${Math.round(r.rd * 2)}`}</span></div>`;
      if (T.mode === 'rated') intro.innerHTML = head + diff;
      else {
        const btn = ([k, name, about]) => `<button data-theme="${k}" title="${esc(about)}" aria-pressed="${T.theme === k}">${esc(name)}</button>`;
        const grid = `<div class="pz-themes">${THEMES.map(btn).join('')}</div><p class="field-note">Mating patterns</p><div class="pz-themes">${MATE_THEMES.map(btn).join('')}</div>`;
        intro.innerHTML = head + (T.theme ? `<p class="field-note">Theme: <b>${esc(themeName(T.theme))}</b> · ${esc(themeInfo(T.theme)?.[2] || '')}</p>` : '<p class="field-note">Pick a theme.</p>') + grid + diff;
      }
    } else if (T.mode === 'theme' && T.drill) {
      const d = T.drill;
      intro.innerHTML = `<div class="banner"><p><b>${esc(d.title)}</b>: puzzle ${Math.min(d.tried + (T.cur && !T.cur.done ? 1 : 0), d.count)} of ${d.count} · ${d.solved} solved first time</p>
        <div class="row"><button data-pz="leave">Back to Train</button></div></div>`;
    } else if (T.mode === 'mistakes') {
      const due = dueCards().length, all = st.cards.length;
      intro.innerHTML = all
        ? `<p class="field-note">${due ? `<b>${due}</b> of your ${all} positions ${due === 1 ? 'is' : 'are'} due.` : `Nothing due right now (${all} position${all === 1 ? '' : 's'} saved).`} Right answers come back later each time; misses come back in ten minutes.</p>
           ${T.cur ? '' : `<div class="row">${due ? '<button class="primary" data-pz="next">Start</button>' : '<button data-pz="anyway">Practise them anyway</button>'}</div>`}`
        : '<p class="field-note">No positions yet. Review a game, then press <b>Add to My mistakes</b>: every mistake and blunder becomes a puzzle here.</p><div class="row"><button data-goto-tab="review">Review a game</button><button data-goto-tab="many">Review many games</button></div>';
    } else if (T.mode === 'streak') {
      const S = T.streak;
      const best = ctx.store.get('streakBest', 0);
      intro.innerHTML = S?.running
        ? `<div class="pz-rush"><span class="clock">${S.score}</span><span>in a row · puzzles get harder each time</span></div>`
        : `<p class="field-note">No clock: puzzles start easy and get harder each time. One wrong move ends the streak; you can skip one puzzle. Not rated.</p>
           <div class="row"><button class="primary" data-pz="streak">Start</button>${best ? `<span class="muted small">Best: ${best}</span>` : ''}</div>`;
    } else if (T.mode === 'wood') {
      const W = T.wood;
      if (!W) {
        intro.innerHTML = `<p class="field-note">The Woodpecker method: one fixed set of puzzles, a little below your rating, solved again and again. Each cycle you see the same puzzles and aim to go faster. Not rated.</p>
          <div class="seg" id="woodSize">${[50, 100, 200].map((n) => `<button data-wsize="${n}" aria-pressed="${T.woodSize === n}">${n} puzzles</button>`).join('')}</div>
          <div class="row"><button class="primary" data-pz="woodnew"${T.woodBuilding ? ' disabled' : ''}>${T.woodBuilding ? 'Making your set…' : 'Make my set'}</button></div>`;
      } else {
        const cyc = W.cycles[W.cycles.length - 1];
        const prev = W.cycles.filter((c) => c.finished);
        const rows = W.cycles.map((c, i) => `<tr><th scope="row">${i + 1}</th><td>${c.done}/${W.size}</td><td>${c.done ? Math.round((c.right / c.done) * 100) + '%' : '–'}</td><td>${mmss(c.ms)}</td></tr>`).join('');
        intro.innerHTML = `<p class="field-note">Set of ${W.size} puzzles around ${W.rating}. Cycle ${W.cycles.length}: ${cyc.done} of ${W.size} solved${cyc.finished ? ' (done)' : ''}.</p>
          <table class="rv-table"><thead><tr><th>Cycle</th><th>Done</th><th>Right</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table>
          <div class="row">${cyc.finished ? '<button class="primary" data-pz="woodcycle">Start the next cycle</button>' : T.cur ? '' : `<button class="primary" data-pz="next">${cyc.done ? 'Continue' : 'Start'}</button>`}<button data-pz="woodreset">New set</button></div>
          ${prev.length >= 1 && cyc.finished ? `<p class="field-note">${prev.length > 1 ? `Cycle ${prev.length} took ${mmss(prev[prev.length - 1].ms)} against ${mmss(prev[prev.length - 2].ms)} before.` : 'Now do it again, faster.'}</p>` : ''}`;
      }
    } else if (T.mode === 'rush') {
      const R = T.rush;
      const best = ctx.store.get('rushBest' + T.rushMinutes, 0);
      intro.innerHTML = R?.running
        ? `<div class="pz-rush"><span class="clock" id="pzClock">${T.rushMinutes}:00</span><span><b>${R.score}</b> solved</span><span class="strikes" aria-label="${R.strikes} of 3 misses">${[0, 1, 2].map((i) => `<i class="${i < R.strikes ? 'x' : ''}"></i>`).join('')}</span></div>`
        : `<p class="field-note">Solve as many as you can before the clock runs out. Puzzles start easy and get harder; three wrong moves end the run. Not rated.</p>
           <div class="seg" id="pzRushLen">${[3, 5].map((m) => `<button data-min="${m}" aria-pressed="${T.rushMinutes === m}">${m} minutes</button>`).join('')}</div>
           <div class="row"><button class="primary" data-pz="rush">Start</button>${best ? `<span class="muted small">Best: ${best}</span>` : ''}</div>`;
      if (R?.running) rushTick();
    }
    const cur = T.cur;
    $('pzBox').hidden = !cur && !T.error && !T.loading;
    if (cur) {
      const p = cur.p;
      if (cur.kind === 'mistake') {
        $('pzTitle').textContent = `${p.move}${p.tag === 'blunder' ? '??' : '?'} · ${p.title || 'your game'}`;
        $('pzMeta').innerHTML = p.game ? `<a href="${esc(p.game)}" target="_blank" rel="noopener">the game ↗</a>` : '';
      } else {
        $('pzTitle').textContent = cur.done || T.mode === 'rush' ? `Puzzle ${p.id} · rated ${p.rating}` : `Puzzle ${p.id}`;
        $('pzMeta').textContent = cur.done && p.plays ? `${fmt(p.plays)} plays` : '';
      }
      $('pzAfter').innerHTML = cur.done && cur.kind === 'lichess' && T.mode !== 'rush'
        ? `<div class="pz-tags">${p.themes.filter((t) => !['short', 'long', 'veryLong', 'oneMove', 'master', 'masterVsMaster', 'superGM'].includes(t)).map((t) => `<span class="tag">${esc(themeName(t))}</span>`).join('')}</div>
           <p class="field-note">${p.game ? `From <a href="${esc(p.game)}" target="_blank" rel="noopener">a game on lichess ↗</a>` : ''}${p.openings?.length ? ` · ${esc(p.openings[0].replace(/_/g, ' '))}` : ''}</p>`
        : '';
    } else if (!T.error) $('pzAfter').innerHTML = '';
    const strip = T.strip.slice(-20);
    $('pzStrip').innerHTML = strip.map((s) => `<i class="${s.ok ? 'ok' : 'no'}" title="${s.ok ? 'Solved' : 'Missed'}${s.rating ? ' · ' + s.rating : ''}">${s.ok ? '✓' : '✗'}</i>`).join('');
    $('pzNote').hidden = T.mode === 'mistakes';
  }

  function renderBoard() {
    const cur = T.cur;
    board.setBadges([]);
    if (!cur) {
      board.mode = 'view';
      board.setLegal(null);
      board.setMarks({});
      board.setArrows([]);
      const fen = T.lastFen || ctx.startFen;
      board.setFen(fen, {});
      ctx.status(T.mode === 'mistakes' ? 'My mistakes' : T.mode === 'rush' ? 'Rush' : 'Puzzles');
      return;
    }
    const shown = cur.view != null ? cur.line[cur.view] : cur.tried || { fen: cur.fen, last: cur.last };
    const inf = info(shown.fen);
    board.mode = 'play';
    board.setMarks(cur.view != null ? {} : cur.marks);
    board.setFen(shown.fen, { lastMove: shown.last, check: inf.check });
    board.setArrows(cur.view != null ? [] : cur.arrows);
    board.setBadges(cur.view != null ? [] : cur.badges);
    const canMove = cur.stage === 'user' && !cur.done && !cur.tried && cur.view == null;
    board.setLegal(canMove ? { color: cur.solver, dests: ctx.destsOf(inf), onMove: userMove } : null);
    T.lastFen = cur.fen;
    if (cur.done) ctx.showNavs();
    ctx.status(cur.done ? (cur.view != null ? `Move ${cur.view} of ${cur.line.length - 1}` : 'Puzzle over') : `${colorName(cur.solver)} to play`);
  }

  function nav(where) {
    const cur = T.cur;
    if (!cur || !cur.done) return false;
    const n = cur.line.length - 1;
    const at = cur.view ?? n;
    const to = Math.max(0, Math.min(n, { first: 0, prev: at - 1, next: at + 1, last: n }[where]));
    cur.view = to === n ? null : to;
    ctx.render();
    return true;
  }

  function setMode(m) {
    if (T.mode === m && !T.drill) return;
    if (T.rush?.running) {
      clearInterval(T.rush.timer);
      T.rush.running = false;
      ctx.store.set('rushBest' + T.rushMinutes, Math.max(T.rush.score, ctx.store.get('rushBest' + T.rushMinutes, 0)));
    }
    T.rush = m === 'rush' ? T.rush : null;
    if (T.streak?.running) {
      T.streak.running = false;
      ctx.store.set('streakBest', Math.max(T.streak.score, ctx.store.get('streakBest', 0)));
    }
    T.streak = null;
    T.mode = m;
    T.drill = null;
    T.cur = null;
    T.error = null;
    T.loading = false;
    T.strip = [];
    ctx.setSeg('pzMode', 'mode', m);
    say('', '');
    setActions([]);
    renderPane();
    ctx.render();
    if (m === 'rated' || (m === 'theme' && T.theme)) next();
  }

  function onClick(e) {
    const t = e.target;
    const mode = t.closest('#pzMode [data-mode]');
    if (mode) { setMode(mode.dataset.mode); return; }
    const diff = t.closest('#pzDiff [data-diff]');
    if (diff) {
      T.difficulty = +diff.dataset.diff;
      ctx.store.set('pzDifficulty', T.difficulty);
      T.queue = [];
      renderPane();
      if ((!T.cur || T.cur.done) && (T.mode !== 'theme' || T.theme)) next();
      return;
    }
    const th = t.closest('[data-theme]');
    if (th) { T.theme = th.dataset.theme; T.queue = []; T.queueKey = null; renderPane(); next(); return; }
    const ws = t.closest('#woodSize [data-wsize]');
    if (ws) { T.woodSize = +ws.dataset.wsize; ctx.store.set('woodSize', T.woodSize); renderPane(); return; }
    const len = t.closest('#pzRushLen [data-min]');
    if (len) { T.rushMinutes = +len.dataset.min; ctx.store.set('rushMinutes', T.rushMinutes); renderPane(); return; }
    const b = t.closest('[data-pz]');
    if (!b) return;
    const act = b.dataset.pz;
    const cur = T.cur;
    if (act === 'next') {
      if (T.drill && T.drill.tried >= T.drill.count) { leaveDrill(); return; }
      next();
    } else if (act === 'retry') next();
    else if (act === 'hint') hint();
    else if (act === 'solution') showSolution();
    else if (act === 'skip' && T.rush?.running) { T.rush.strikes++; pushStrip(false, cur.p); if (T.rush.strikes >= 3) endRush(); else next(); }
    else if (act === 'rush') startRush();
    else if (act === 'streak') startStreak();
    else if (act === 'skip' && T.streak?.running && !T.streak.skipUsed) { T.streak.skipUsed = true; next(); }
    else if (act === 'woodnew') buildWood(T.woodSize);
    else if (act === 'woodcycle' && T.wood) { T.wood.cycles.push({ started: Date.now(), ms: 0, right: 0, done: 0 }); T.wood.pos = 0; woodSave(T.wood); nextWood(); }
    else if (act === 'woodreset') { T.wood = null; woodSave(null); T.cur = null; renderPane(); ctx.render(); }
    else if (act === 'anyway') { T.anyway = true; T.anywayList = null; next(); }
    else if (act === 'leave') leaveDrill();
    else if (act === 'analyse' && cur) {
      const start = cur.kind === 'lichess' ? cur.line[Math.min(1, cur.line.length - 1)].fen : cur.p.fen;
      ctx.playFrom(start, []);
    } else if (act === 'lichess' && cur?.p.id) window.open(`https://lichess.org/training/${encodeURIComponent(cur.p.id)}`, '_blank', 'noopener');
    else if (act === 'remove' && cur?.kind === 'mistake') { removeCard(cur.p.id); ctx.toast('Removed'); next(); }
  }

  function leaveDrill() {
    T.drill = null;
    T.cur = null;
    T.mode = 'rated';
    ctx.setSeg('pzMode', 'mode', 'rated');
    ctx.setTab('lessons');
  }

  function onShow() {
    renderPane();
    if (!T.cur && !T.loading && !T.error && (T.mode === 'rated' || (T.mode === 'theme' && T.theme))) next();
  }

  function onHide() {
    if (T.rush?.running) endRush();
  }

  function bind() {
    $('pzMode').addEventListener('click', onClick);
    $('pzIntro').addEventListener('click', onClick);
    $('pzActions').addEventListener('click', onClick);
    ctx.setSeg('pzMode', 'mode', T.mode);
  }

  function showMistakes() { setMode('mistakes'); }

  function practiseTheme(theme) {
    setMode('theme');
    T.theme = theme;
    T.queue = [];
    T.queueKey = null;
    renderPane();
    next();
  }

  return { bind, onShow, onHide, renderBoard, nav, startDrill, showMistakes, practiseTheme, state: T };
}
