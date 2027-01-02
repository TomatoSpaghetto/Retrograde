const other = (c) => (c === 'w' ? 'b' : 'w');
const NAME = { w: 'White', b: 'Black' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const TIME_CONTROLS = [
  { id: '', label: 'No clock' },
  { id: '60+0', label: '1 min' },
  { id: '120+1', label: '2 | 1' },
  { id: '180+0', label: '3 min' },
  { id: '180+2', label: '3 | 2' },
  { id: '300+0', label: '5 min' },
  { id: '300+3', label: '5 | 3' },
  { id: '600+0', label: '10 min' },
  { id: '600+5', label: '10 | 5' },
  { id: '900+10', label: '15 | 10' },
  { id: '1800+0', label: '30 min' },
  { id: '1800+20', label: '30 | 20' },
  { id: '3600+0', label: '60 min' },
];

export function parseTc(id) {
  const m = /^(\d{1,5})\+(\d{1,3})$/.exec(String(id || ''));
  if (!m) return null;
  const base = +m[1] * 1000, inc = +m[2] * 1000;
  if (base < 15000 || base > 3 * 3600 * 1000 || inc > 180000) return null;
  return { base, inc };
}

export function tcLabel(tc) {
  if (!tc) return 'No clock';
  const t = TIME_CONTROLS.find((x) => x.id === `${tc.base / 1000}+${tc.inc / 1000}`);
  return t ? t.label : `${Math.round(tc.base / 60000)} | ${tc.inc / 1000}`;
}

export function clockText(ms) {
  ms = Math.max(0, ms);
  if (ms < 10000) return (Math.floor(ms / 100) / 10).toFixed(1);
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

export function canMate(fen, side) {
  const board = fen.split(' ')[0];
  const mine = [...board].filter((c) => /[a-z]/i.test(c) && (side === 'w' ? c === c.toUpperCase() : c === c.toLowerCase())).map((c) => c.toLowerCase());
  const theirs = [...board].filter((c) => /[a-z]/i.test(c) && (side === 'w' ? c === c.toLowerCase() : c === c.toUpperCase())).map((c) => c.toLowerCase());
  const rest = mine.filter((c) => c !== 'k');
  if (!rest.length) return false;
  if (rest.some((c) => 'qrp'.includes(c))) return true;
  if (rest.length >= 2) return true;
  return theirs.some((c) => c !== 'k');
}

export function makeMatch(ctx) {
  const { S, $, info } = ctx;
  let M = null;
  let timer = 0;
  let flipTimer = 0;
  const now = () => performance.now();

  const remaining = (c) => {
    if (!M?.tc) return Infinity;
    const k = M.clock;
    return k.run === c && !M.paused && !M.over ? k[c] - (now() - k.t0) : k[c];
  };
  const last = () => (ctx.lastFen ? ctx.lastFen() : ctx.gameFen());
  const turn = () => info(last()).turn;
  const name = (c) => M?.names?.[c] || NAME[c];
  const active = () => !!M && !M.over;
  const atEnd = () => S.game && S.game.ply === S.game.moves.length;

  function start({ kind, tc = null, flip = false, me = null, names = null, net = null, start: startFen = null, moves = [] }) {
    clearInterval(timer);
    M = {
      kind, tc, flip, me, net,
      names: names || { w: NAME.w, b: NAME.b },
      clock: { w: tc ? tc.base : 0, b: tc ? tc.base : 0, run: null, t0: 0 },
      paused: false, ask: null, sent: null, over: null, confirm: null,
    };
    S.duel = M;
    const ok = ctx.newGame(startFen || S.setupFen, moves);
    if (!ok) { M = null; S.duel = null; return false; }
    if (kind === 'online') S.orientation = me === 'b' ? 'black' : 'white';
    else if (flip) S.orientation = turn() === 'b' ? 'black' : 'white';
    else S.orientation = 'white';
    if (tc) timer = setInterval(tick, 100);
    lockUi();
    ctx.render();
    ctx.afterMove();
    return true;
  }

  function end() {
    clearInterval(timer);
    clearTimeout(flipTimer);
    const was = M;
    M = null;
    S.duel = null;
    lockUi();
    if (was) ctx.onEnd?.(was);
  }

  function lockUi() {
    const on = active();
    document.body.classList.toggle('locked', on);
    document.body.classList.toggle('seated', !!M);
    ctx.onLock?.(on);
    renderAll();
  }

  function moved(mover) {
    if (!M || M.over) return;
    const k = M.clock;
    if (M.tc) {
      if (k.run === mover) { k[mover] = remaining(mover) + M.tc.inc; }
      if (k.run || mover === 'w' || S.game.moves.length > 1) { k.run = other(mover); k.t0 = now(); }
    }
    if (M.kind === 'online') {
      if (mover === M.me || M.ask?.type === 'takeback') M.ask = null;
      if (mover !== M.me || M.sent?.type === 'takeback') M.sent = null;
    } else {
      M.ask = null;
      M.sent = null;
    }
    M.confirm = null;
    const fen = last();
    const res = resultOf(fen);
    if (res) { finish(res.result, res.text); return; }
    if (M.kind === 'pass' && M.flip) {
      clearTimeout(flipTimer);
      flipTimer = setTimeout(() => { if (M && !M.over) { S.orientation = turn() === 'b' ? 'black' : 'white'; ctx.render(); } }, 380);
    }
    renderAll();
  }

  function resultOf(fen) {
    const text = ctx.gameOverText(fen);
    if (!text) return null;
    const inf = info(fen);
    const result = inf.outcome?.kind === 'checkmate' ? (inf.outcome.winner === 'w' ? '1-0' : '0-1') : '1/2-1/2';
    return { result, text };
  }

  function finish(result, text) {
    if (!M || M.over) return;
    if (M.tc && M.clock.run) { M.clock[M.clock.run] = Math.max(0, remaining(M.clock.run)); }
    M.clock.run = null;
    clearInterval(timer);
    M.over = { result, text, at: Date.now() };
    M.ask = null;
    M.sent = null;
    M.confirm = null;
    ctx.onOver?.(M.over, M);
    lockUi();
    ctx.render();
    ctx.afterMove();
  }

  function flag(side, { quiet = false } = {}) {
    if (!M || M.over) return;
    if (M.kind === 'online' && !quiet) M.net?.send({ t: 'flag', who: side });
    const fen = last();
    const win = other(side);
    if (canMate(fen, win)) finish(win === 'w' ? '1-0' : '0-1', `${name(side)} ran out of time. ${name(win)} wins.`);
    else finish('1/2-1/2', `${name(side)} ran out of time, but ${name(win)} can't checkmate, so it's a draw.`);
  }

  function tick() {
    if (!M || M.over || !M.tc) return;
    const r = M.clock.run;
    if (r && !M.paused && remaining(r) <= 0) {
      if (M.kind === 'online' && r !== M.me) { ctx.onOppFlag?.(M); if (remaining(r) > -M.net?.grace) { renderSeats(); return; } }
      flag(r);
      return;
    }
    renderSeats();
  }

  function canMove(color) {
    if (!M) return true;
    if (M.over || M.paused || M.confirm || !atEnd()) return false;
    if (M.ask && M.kind === 'pass') return false;
    if (M.kind === 'online') return color === M.me && turn() === M.me;
    return true;
  }

  function takebackPlies() {
    if (!M || !S.game) return 0;
    const n = S.game.moves.length;
    if (!n) return 0;
    if (M.kind === 'online') return turn() === M.me ? (n >= 2 ? 2 : 0) : 1;
    return 1;
  }

  function doTakeback(n) {
    if (!n || !S.game) return;
    ctx.undo(n);
    if (M.tc) { M.clock.run = turn(); M.clock.t0 = now(); if (S.game.moves.length === 0) M.clock.run = null; }
    if (M.kind === 'pass' && M.flip) S.orientation = turn() === 'b' ? 'black' : 'white';
    ctx.render();
    ctx.afterMove();
  }

  function request(type) {
    if (!active()) return;
    if (M.kind === 'pass') {
      if (type === 'resign') { M.confirm = { type: 'resign' }; renderAll(); return; }
      if (type === 'takeback') {
        const n = takebackPlies();
        if (!n) return;
        const by = other(turn());
        M.ask = { type, by, san: S.game.moves[S.game.moves.length - 1].s };
      } else if (type === 'draw') {
        M.ask = { type, by: turn() };
      }
      renderAll();
      ctx.render();
      return;
    }
    if (type === 'resign') { M.confirm = { type: 'resign' }; renderAll(); return; }
    if (type === 'abort') { M.net?.send({ t: 'abort' }); finish('*', 'Game aborted.'); return; }
    const n = type === 'takeback' ? takebackPlies() : 0;
    if (type === 'takeback' && !n) return;
    const ply = S.game.moves.length;
    M.sent = { type, at: Date.now(), ply, to: ply - n };
    M.net?.send(type === 'draw' ? { t: 'draw', ply } : { t: 'takeback', ply, to: ply - n });
    renderAll();
  }

  function answer(yes) {
    if (!M) return;
    const a = M.ask;
    M.ask = null;
    if (!a) { renderAll(); return; }
    if (M.kind === 'online') {
      if (yes && a.type === 'takeback') {
        if (S.game.moves.length !== a.ply || a.to !== a.ply - a.n) { M.net?.send({ t: 'no', of: 'takeback', ply: a.ply }); renderAll(); return; }
        doTakeback(a.n);
        M.net?.send({ t: 'yes', of: 'takeback', ply: a.ply, to: a.to, ms: (S.game?.moves || []).map((m) => m.u).join(' ') });
        renderAll();
        return;
      }
      M.net?.send({ t: yes ? 'yes' : 'no', of: a.type, ply: a.ply });
    }
    if (yes && a.type === 'draw') { finish('1/2-1/2', 'Draw agreed.'); return; }
    if (yes && a.type === 'takeback') doTakeback(takebackPlies());
    renderAll();
    ctx.render();
  }

  function resign(side) {
    if (!active()) return;
    M.confirm = null;
    if (M.kind === 'online') { M.net?.send({ t: 'resign' }); side = M.me; }
    finish(side === 'w' ? '0-1' : '1-0', M.kind === 'online' ? `You resigned. ${name(other(side))} wins.` : `${name(side)} resigned. ${name(other(side))} wins.`);
  }

  function pause(on) {
    if (!active() || M.kind !== 'pass' || !M.tc) return;
    if (on && !M.paused) {
      if (M.clock.run) M.clock[M.clock.run] = remaining(M.clock.run);
      M.paused = true;
    } else if (!on && M.paused) {
      M.paused = false;
      M.clock.t0 = now();
    }
    renderAll();
    ctx.render();
  }

  function remote(msg) {
    if (!M) return;
    if (msg.t === 'resign' && !M.over) finish(M.me === 'w' ? '1-0' : '0-1', `${name(other(M.me))} resigned. You win.`);
    else if (msg.t === 'abort' && !M.over) finish('*', `${name(other(M.me))} aborted the game.`);
    else if ((msg.t === 'draw' || msg.t === 'takeback') && !M.over) {
      if (msg.t === 'takeback') {
        const n = turn() === M.me ? 1 : 2;
        if (S.game.moves.length < n || msg.to !== S.game.moves.length - n) return false;
        M.ask = { type: 'takeback', by: other(M.me), n, ply: msg.ply, to: msg.to };
      } else M.ask = { type: 'draw', by: other(M.me), ply: msg.ply };
      renderAll();
    } else if (msg.t === 'yes' && msg.of === 'draw' && M.sent?.type === 'draw' && !M.over) {
      M.sent = null;
      finish('1/2-1/2', 'Draw agreed.');
    } else if (msg.t === 'no' && M.sent && msg.of === M.sent.type) {
      const t = M.sent.type;
      M.sent = null;
      ctx.toast(t === 'draw' ? 'Your draw offer was declined.' : 'Your takeback request was declined.');
      renderAll();
    }
  }

  function seatHtml(c, top) {
    const low = M.tc && remaining(c) < Math.min(20000, M.tc.base / 5);
    const run = M.tc && M.clock.run === c && !M.paused && !M.over;
    const me = M.kind === 'online' && c === M.me;
    const who = M.kind === 'online' ? `${esc(name(c))}${me ? ' <span class="muted">(you)</span>' : ''}` : esc(name(c));
    return { who, clock: M.tc ? clockText(remaining(c)) : '', cls: `seat${run ? ' run' : ''}${low ? ' low' : ''}${top ? ' top' : ' bottom'}`, c };
  }

  let seatKey = '';
  function renderSeats() {
    const top = $('seatTop'), bot = $('seatBottom');
    if (!top || !bot) return;
    if (!M || S.tab !== 'play') { top.hidden = bot.hidden = true; seatKey = ''; return; }
    const bottom = S.orientation === 'black' ? 'b' : 'w';
    for (const [el, c, isTop] of [[top, other(bottom), true], [bot, bottom, false]]) {
      const s = seatHtml(c, isTop);
      el.hidden = false;
      if (el.className !== s.cls) el.className = s.cls;
      const k = `${s.c}|${s.who}`;
      if (el.dataset.k !== k) {
        el.dataset.k = k;
        el.innerHTML = `<span class="seat-who"><i class="seat-dot ${s.c}"></i><b>${s.who}</b></span><span class="seat-clock" role="timer" aria-label="${NAME[s.c]}'s clock">${s.clock}</span>`;
      } else {
        const ck = el.querySelector('.seat-clock');
        if (ck.textContent !== s.clock) ck.textContent = s.clock;
      }
    }
    seatKey = bottom;
  }

  function boxHtml() {
    if (!M) return '';
    if (M.over) {
      const again = M.kind === 'online'
        ? `<button class="primary" data-m="rematch"${M.net?.canRematch?.() === false ? ' disabled' : ''}>${M.net?.rematchLabel?.() || 'Rematch'}</button><button data-m="leave">New opponent</button>`
        : '<button class="primary" data-m="again">Play again</button><button data-m="done">Done</button>';
      return `<div class="match-result" role="status"><b>${esc(M.over.text)}</b></div><div class="row match-acts">${again}</div>`;
    }
    let ask = '';
    if (M.kind === 'online' && M.net?.away?.() && !M.confirm) {
      const who = esc(name(other(M.me)));
      const n = S.game?.moves.length || 0;
      const acts = n < 2
        ? '<button class="primary" data-m="abort">Abort the game</button><button data-m="wait">Keep waiting</button>'
        : '<button class="primary" data-m="claim-win">Claim the win</button><button data-m="claim-draw">Call it a draw</button><button data-m="wait">Keep waiting</button>';
      ask = `<div class="match-ask" role="alertdialog" aria-label="Opponent gone"><p>${who} hasn't been heard from for a minute. They may have closed the page or lost their connection.</p><div class="row">${acts}</div></div>`;
    } else if (M.confirm?.type === 'resign') {
      ask = M.kind === 'online'
        ? `<div class="match-ask" role="alertdialog" aria-label="Resign"><p>Resign this game?</p><div class="row"><button class="danger" data-m="resign-yes" data-side="${M.me}">Resign</button><button data-m="cancel">Keep playing</button></div></div>`
        : `<div class="match-ask" role="alertdialog" aria-label="Resign"><p>Who is resigning?</p><div class="row"><button class="danger" data-m="resign-yes" data-side="w">White resigns</button><button class="danger" data-m="resign-yes" data-side="b">Black resigns</button><button data-m="cancel">Cancel</button></div><p class="muted small"><button class="linkish" data-m="abandon">End the game without a result</button></p></div>`;
    } else if (M.ask) {
      const a = M.ask;
      const who = M.kind === 'online' ? esc(name(a.by)) : name(a.by);
      const lead = M.kind === 'online' ? 'Do' : `${name(other(a.by))}, do`;
      const what = M.kind === 'online' ? (a.n === 2 ? 'their last move and yours' : 'their last move') : esc(a.san);
      const q = a.type === 'draw' ? `${who} offers a draw. ${lead} you accept?` : `${who} would like to take back ${what}. ${lead} you agree?`;
      ask = `<div class="match-ask" role="alertdialog" aria-label="${a.type === 'draw' ? 'Draw offer' : 'Takeback request'}"><p>${q}</p><div class="row"><button class="primary" data-m="yes">${a.type === 'draw' ? 'Accept draw' : 'Allow'}</button><button data-m="no">${a.type === 'draw' ? 'Decline' : 'No'}</button></div></div>`;
    } else if (M.sent) {
      ask = `<p class="muted small match-wait">${M.sent.type === 'draw' ? 'Draw offered.' : 'Takeback asked for.'} Waiting for ${esc(name(other(M.me)))}…</p>`;
    }
    const n = S.game?.moves.length || 0;
    const canAbort = M.kind === 'online' && n < 2;
    const acts = [
      M.kind === 'online' && canAbort ? '<button data-m="abort">Abort</button>' : '',
      `<button data-m="takeback"${takebackPlies() && !M.sent && !M.ask ? '' : ' disabled'}>${M.kind === 'online' ? 'Ask to take back' : 'Take back'}</button>`,
      `<button data-m="draw"${M.sent || M.ask || n < 2 ? ' disabled' : ''}>Offer draw</button>`,
      M.kind === 'pass' && M.tc ? `<button data-m="pause">${M.paused ? 'Resume' : 'Pause'}</button>` : '',
      `<button class="danger-ghost" data-m="resign">Resign</button>`,
    ].join('');
    const note = M.paused ? '<p class="msg">Paused. Press Resume to carry on.</p>' : '';
    return `<div class="row match-acts">${acts}</div>${note}${ask}`;
  }

  let boxKey = '';
  function renderBox() {
    const box = $('matchBox');
    if (!box) return;
    if (!M) { box.hidden = true; box.innerHTML = ''; boxKey = ''; return; }
    const h = boxHtml();
    box.hidden = false;
    if (h !== boxKey) { boxKey = h; box.innerHTML = h; }
  }

  function renderAll() { renderSeats(); renderBox(); }

  $('matchBox')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b || !M) return;
    const m = b.dataset.m;
    if (m === 'takeback' || m === 'draw' || m === 'resign' || m === 'abort') request(m);
    else if (m === 'yes') answer(true);
    else if (m === 'no') answer(false);
    else if (m === 'cancel') { M.confirm = null; renderAll(); }
    else if (m === 'resign-yes') resign(b.dataset.side);
    else if (m === 'abandon') { M.confirm = null; finish('*', 'Game ended without a result.'); }
    else if (m === 'pause') pause(!M.paused);
    else if (m === 'again') { const o = { kind: M.kind, tc: M.tc, flip: M.flip, start: S.game?.start }; start(o); }
    else if (m === 'done') { end(); ctx.onDone?.(); ctx.render(); ctx.afterMove(); }
    else if (m === 'rematch') M.net?.rematch?.();
    else if (m === 'claim-win') M.net?.claim?.('win');
    else if (m === 'claim-draw') M.net?.claim?.('draw');
    else if (m === 'wait') M.net?.wait?.();
    else if (m === 'leave') M.net?.leave?.();
    ctx.render();
  });

  return {
    get state() { return M; },
    active, locked: active, start, end, moved, canMove, finish, flag, remote, request, answer, resign, pause, remaining,
    render: renderAll, takebackPlies, doTakeback,
  };
}
