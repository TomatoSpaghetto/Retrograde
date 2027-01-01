import { Engine, formatEval } from './engine.js';
import { engineSettings } from './settings.js';
import { winPercent } from './accuracy.js';
import { logActivity } from './plan.js';
import { colorName, sideOf } from './chess-util.js';

const KEY = 'retrograde.convert.v1';
export function convertCards() {
  try { const c = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(c) ? c : []; } catch { return []; }
}
function saveCards(cards) { try { localStorage.setItem(KEY, JSON.stringify(cards.slice(-80))); } catch {} }

export function addConvertCards(list) {
  const cards = convertCards();
  let added = 0;
  for (const c of list) {
    if (cards.some((x) => x.id === c.id)) continue;
    cards.push({ ...c, added: Date.now(), tries: 0, done: false });
    added++;
  }
  if (added) saveCards(cards);
  return added;
}

export function collectFromReview(res, { title, url, result }) {
  const me = res.me;
  if (!me || !result || result === '*') return 0;
  const mine = result === '1/2-1/2' ? 0.5 : (result === '1-0') === (me === 'w') ? 1 : 0;
  const cards = convertCards();
  let added = 0;
  const add = (kind, p) => {
    const id = `${url || title}|${p.ply}|${kind}`;
    if (cards.some((c) => c.id === id)) return;
    cards.push({ id, kind, fen: res.positions[p.i], side: me, ply: p.ply, wb: Math.round(p.wb), title, url: url || null, added: Date.now(), tries: 0, done: false });
    added++;
  };
  const myMoves = res.per.filter((p) => p.mover === me);
  if (mine < 1) {
    const win = myMoves.find((p) => p.wb >= 85 && p.before.mate == null);
    if (win) add('convert', win);
  }
  if (mine === 0) {
    const level = myMoves.filter((p) => p.i >= 16 && p.wb >= 35 && p.wb <= 65);
    const last = level[level.length - 1];
    if (last) add('hold', last);
  }
  if (added) saveCards(cards);
  return added;
}

export function createConvert(ctx) {
  const { esc, board, info } = ctx;
  const C = { box: null, cur: null, engine: null, gen: 0 };

  const engine = () => C.engine || (C.engine = new Engine('convert', () => ({ net: engineSettings().net, threads: 1, hash: 64 })));
  const mine = (score) => (score.mate != null ? { mate: -score.mate } : { cp: -score.cp });
  const evalText = (s, side) => formatEval(side === 'w' ? s : (s.mate != null ? { mate: -s.mate } : { cp: -s.cp }));

  function list() {
    const cards = convertCards();
    const kinds = [['convert', 'Convert the win', 'You were clearly winning (85% or more) and didn\'t win. Win it this time, against full-strength Stockfish.'],
      ['hold', 'Hold the draw', 'The game was level and you lost it. Hold the balance for 20 moves.']];
    return kinds.map(([k, name, about]) => {
      const mineCards = cards.filter((c) => c.kind === k);
      const items = mineCards.slice().reverse().slice(0, 12).map((c) => `<button data-cv="start" data-v="${esc(c.id)}"${c.done ? ' class="done"' : ''}><span class="who">${esc(c.title)}</span><span class="sub">move ${Math.ceil(c.ply / 2)} · ${c.kind === 'convert' ? `${c.wb}% winning` : `${c.wb}%`}${c.done ? ' · done' : c.tries ? ` · ${c.tries} tr${c.tries === 1 ? 'y' : 'ies'}` : ''}</span></button>`).join('');
      return `<section class="ls-sec"><h3>${name}</h3><p class="field-note">${about}</p>${items ? `<div class="import-list">${items}</div>` : '<p class="field-note">None yet. Review your games in the Review tab, with your chess.com username known, and positions show up here.</p>'}</section>`;
    }).join('');
  }

  function render() {
    if (!C.box) return;
    const c = C.cur;
    const head = `<div class="ls-head"><button data-ls="list">← Train</button><h3>${c ? (c.card.kind === 'convert' ? 'Convert the win' : 'Hold the draw') : 'From your games'}</h3>${c ? '<button data-cv="back">All positions</button>' : ''}</div>`;
    if (!c) { C.box.innerHTML = head + list(); return; }
    const ev = c.score ? evalText(c.score, c.card.side) : '';
    const acts = [];
    if ((c.state === 'user' || c.state === 'failed') && c.history.length > 1) acts.push(['undo', 'Take back']);
    acts.push(['restart', 'Start again']);
    if (c.state === 'done' || c.state === 'failed') acts.push(['next', 'Next position']);
    C.box.innerHTML = `${head}
      <p class="field-note">${esc(c.card.title)}, move ${Math.ceil(c.card.ply / 2)}. You're ${colorName(c.card.side)}${ev ? ` · Stockfish: ${esc(ev)}` : ''}.</p>
      <p class="ls-goal"><b>Goal:</b> ${c.card.kind === 'convert' ? 'win: mate, or get so far ahead (+8) that it\'s over' : 'hold the balance for 20 moves, or draw'}. ${c.card.kind === 'convert' ? 'If your edge drops below +1, the win has slipped.' : 'Falling to −2.5 or worse loses.'}</p>
      <p class="pz-say ${c.cls ? 'msg ' + c.cls : ''}" aria-live="polite">${c.msg || ''}</p>
      <div class="row">${acts.map(([a, t]) => `<button data-cv="${a}">${t}</button>`).join('')}</div>
      <p class="field-note">Moves played: ${c.moves}</p>`;
  }

  function start(card) {
    C.gen++;
    C.cur = { card, fen: card.fen, history: [{ fen: card.fen, last: null }], moves: 0, state: 'user', score: null, msg: 'Your move.', cls: '' };
    ctx.setOrientation(card.side === 'w' ? 'white' : 'black');
    const cards = convertCards();
    const k = cards.find((x) => x.id === card.id);
    if (k) { k.tries++; saveCards(cards); }
    render();
    ctx.render();
  }

  async function onMove(u) {
    const c = C.cur;
    if (!c || c.state !== 'user') return;
    const r = ctx.apply(c.fen, u);
    if (!r.ok) return;
    const gen = C.gen;
    c.fen = r.fen;
    c.history.push({ fen: r.fen, last: [u.slice(0, 2), u.slice(2, 4)] });
    c.moves++;
    c.state = 'bot';
    c.msg = 'Stockfish is thinking…';
    c.cls = 'muted';
    render();
    ctx.render();
    if (finished(r.fen)) return;
    try {
      const res = await engine().go(c.fen, { movetime: 700, keep: true, relative: true });
      if (gen !== C.gen) return;
      const l = res.lines[0];
      if (l) c.score = mine(l.mate != null ? { mate: l.mate } : { cp: l.cp });
      if (judge()) return;
      const rr = res.best && ctx.apply(c.fen, res.best);
      if (!rr?.ok) throw new Error('no move');
      c.fen = rr.fen;
      c.history.push({ fen: rr.fen, last: [res.best.slice(0, 2), res.best.slice(2, 4)] });
      if (finished(rr.fen)) return;
      c.state = 'user';
      c.msg = `${rr.san}. Your move.${c.warn ? ' ' + c.warn : ''}`;
      c.cls = c.warn ? 'warn' : '';
      c.warn = null;
    } catch (err) {
      if (gen !== C.gen) return;
      c.state = 'user';
      c.msg = 'Stockfish couldn\'t move: ' + (err?.message || err);
      c.cls = 'bad';
    }
    render();
    ctx.render();
  }

  function finished(fen) {
    const c = C.cur;
    const o = info(fen).outcome;
    if (!o) return false;
    const won = o.kind === 'checkmate' && o.winner === c.card.side;
    if (c.card.kind === 'convert') end(won, won ? 'Checkmate. Converted!' : o.kind === 'checkmate' ? 'Checkmated: the win got away.' : 'A draw: the win slipped away.');
    else end(o.kind !== 'checkmate' || won, o.kind === 'checkmate' ? (won ? 'Checkmate: better than a draw!' : 'Checkmated.') : 'Draw: you held it.');
    return true;
  }

  function judge() {
    const c = C.cur;
    const s = c.score;
    if (!s) return false;
    const w = winPercent(s);
    if (c.card.kind === 'convert') {
      if ((s.mate != null && s.mate > 0) || (s.cp ?? 0) >= 800) { end(true, s.mate != null ? `Mate in ${s.mate} on the board: converted!` : `Up ${formatEval(s).replace('+', '')}: the rest is easy. Converted!`); return true; }
      if (s.mate == null && (s.cp ?? 0) < 100) { end(false, `The win has slipped: Stockfish makes it ${evalText(s, c.card.side)} now. Take back and look for something stronger.`); return true; }
      if (w < 75) { c.warn = 'Careful: your advantage is shrinking.'; }
    } else {
      if ((s.mate != null && s.mate < 0) || (s.cp ?? 0) <= -250) { end(false, `That loses: Stockfish makes it ${evalText(s, c.card.side)}. Take back and try again.`); return true; }
      if (c.moves >= 20) { end(true, `20 moves held at ${evalText(s, c.card.side)}. Well defended!`); return true; }
    }
    return false;
  }

  function end(ok, msg) {
    const c = C.cur;
    c.state = ok ? 'done' : 'failed';
    c.msg = msg;
    c.cls = ok ? 'good' : 'bad';
    logActivity('lessons');
    if (ok) {
      const cards = convertCards();
      const k = cards.find((x) => x.id === c.card.id);
      if (k) { k.done = true; saveCards(cards); }
    }
    render();
    ctx.render();
  }

  function undo() {
    const c = C.cur;
    if (!c || c.state === 'bot') return;
    C.gen++;
    const side = c.card.side;
    do { c.history.pop(); } while (c.history.length > 1 && sideOf(c.history[c.history.length - 1].fen) !== side);
    const h = c.history[c.history.length - 1];
    c.fen = h.fen;
    c.moves = Math.max(0, c.moves - 1);
    c.state = 'user';
    c.msg = 'Your move.';
    c.cls = '';
    render();
    ctx.render();
  }

  function renderBoard() {
    const c = C.cur;
    board.setBadges([]);
    board.setArrows([]);
    board.setMarks({});
    if (!c) { board.mode = 'view'; board.setLegal(null); board.setFen(ctx.startFen, {}); ctx.status('From your games'); return; }
    const h = c.history[c.history.length - 1];
    const inf = info(c.fen);
    board.mode = 'play';
    board.setFen(c.fen, { lastMove: h.last, check: inf.check });
    board.setLegal(c.state === 'user' ? { color: c.card.side, dests: ctx.destsOf(inf), onMove } : null);
    ctx.status(c.state === 'user' ? 'Your move' : c.state === 'bot' ? 'Stockfish is thinking…' : c.state === 'done' ? 'Done' : 'Slipped');
  }

  function onClick(e) {
    const b = e.target.closest('[data-cv]');
    if (!b) return false;
    const act = b.dataset.cv;
    if (act === 'start') { const card = convertCards().find((x) => x.id === b.dataset.v); if (card) start(card); }
    else if (act === 'back') { C.gen++; C.cur = null; render(); ctx.render(); }
    else if (act === 'restart' && C.cur) start(C.cur.card);
    else if (act === 'undo') undo();
    else if (act === 'next') {
      const cards = convertCards();
      const id = C.cur?.card.id, k = C.cur?.card.kind;
      const order = cards.filter((x) => x.kind === k).reverse();
      const i = order.findIndex((x) => x.id === id);
      const after = i < 0 ? order : [...order.slice(i + 1), ...order.slice(0, i)];
      const nextCard = after.find((x) => !x.done) || cards.filter((x) => x.kind !== k && !x.done).pop();
      if (nextCard) start(nextCard); else { C.gen++; C.cur = null; render(); ctx.render(); }
    } else return false;
    return true;
  }

  function open(box, kind = null) {
    C.box = box;
    C.cur = null;
    if (kind) {
      const c = convertCards().filter((x) => x.kind === kind && !x.done).pop() || convertCards().filter((x) => x.kind === kind).pop();
      if (c) { start(c); return; }
    }
    render();
    ctx.render();
  }

  function close() { C.gen++; C.cur = null; C.engine?.stop(); }

  return { open, close, render, renderBoard, onClick };
}
