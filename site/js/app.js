import init, * as W from '../pkg/web.js';
import { Board, placementToMap, mapToPlacement, miniBoard, sqFR } from './board.js';
import { pieceSrc, myLooks, onLooks, myLook, lookPrefs, cleanLook } from './looks.js';
import { initLooks } from './looks-ui.js';
import { makeMatch, TIME_CONTROLS, parseTc, tcLabel } from './match.js';
import { makeOnline } from './online.js';
import { Engine, LEVELS, THINK_TIMES, levelLimits, formatEval, winPct, BUILDS, engineAvailability, onEngineDownload, planSearch, whyFull } from './engine.js';
import { engineSettings, updateEngineSettings, onEngineSettings, GRADES, gradeNodes } from './settings.js';
import { cloudEval, tablebase, tablebaseEval, tablebaseText, pieceCount } from './cloud.js';
import { importGames, looksLikeGameLink, parseImport, fromChesscom } from './imports.js';
import { createLibrary } from './library.js';
import { createMany } from './many.js';
import { Grader } from './grader.js';
import { EvalCache } from './evals.js';
import { GuidedSearch } from './guide.js';
import { masterGames, masterPgn } from './explorer.js';
import { loadBook } from './book.js';
import { createReview } from './review.js';
import { createTrainer } from './trainer.js';
import { createLessons } from './lessons.js';
import { createProgress } from './progress.js';
import { addMistakeCards, lessonProgress } from './puzzles.js';
import { threatOf } from './threats.js';
import { loadOpeningNames, openingTrail, openingText } from './opening-names.js';
import { mateName } from './mates.js';
import { copyableMoves, isStandardStart } from './movetext.js';
import { createCoach, ERRORS as MOVE_ERRORS } from './coach.js';
import { sanLine } from './explain.js';
import { lineOf, compareMove } from './judge.js';
import { explainSlip } from './motifs.js';
import { maiaMove, MAIA_LEVELS } from './maia.js';
import { lichessSession, onLichessSession, signInWithLichess, signOutOfLichess, finishLichessSignIn, lichessExplorer, lichessGamePgn } from './lichess.js';

const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fenKey = (f) => (f || '').split(' ').slice(0, 4).join(' ');
const fmt = (n) => Number(n).toLocaleString('en-US');
const store = {
  get(k, d) { try { const v = localStorage.getItem('retrograde.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('retrograde.' + k, JSON.stringify(v)); } catch {} },
};

let FEAT = { retro: false, vision: false };
let board;
let match = null;
let online = null;
const locked = () => !!match?.locked();
const PLAY_PAGES = { play: 'computer', pass: 'pass', online: 'online' };
const modeOf = (opp) => (opp === 'pass' || opp === 'online' ? opp : 'computer');
const pageOf = (mode) => (mode === 'computer' ? 'play' : mode);
const helpOff = () => locked() || modeOf(S.opp) !== 'computer';
const playProfile = () => { const s = engineSettings(); return { net: s.net, threads: s.threads, hash: s.hash }; };
const searchProfile = () => ({ net: engineSettings().searchNet, threads: 1, hash: 16 });
const bot = new Engine('bot', playProfile, { priority: 3 });
const analyst = new Engine('analyst', playProfile, { priority: 1 });
const evalCache = new EvalCache(gradeNodes());
const grader = new Grader(evalCache, searchProfile);

const S = {
  tab: 'setup', page: 'setup', cpu: null, cpuOpp: 'engine', setupSub: 'shot', src: 'screenshot',
  setupFen: START,
  edit: { stm: 'w', castle: { K: true, Q: true, k: true, q: true }, ep: '-' },
  loaded: null,
  game: null,
  opp: 'engine', userColor: 'w', level: 3, think: 0, evalOn: true, arrowOn: false, linesOn: false,
  cloud: null, download: null, importPending: null, importList: null,
  thinking: false, playGen: 0, hint: null,
  threatOn: false, coachOn: false, coach: null, threat: null, maiaElo: 1500,
  A: null, B: null, pathShow: 'B', side: 'w', match: 'exact', ignoreStm: false,
  traceMode: 'both', pathMode: 'both',
  orientation: 'white',
  orient: {},
  replay: null,
  results: { trace: null, path: null },
  workers: { trace: [], path: [] },
  guides: { trace: null, path: null },
  shot: null, reading: null, duel: null, passClock: '300+0', passFlip: true,
};

const infoCache = new Map();
function info(fen) {
  if (infoCache.has(fen)) return infoCache.get(fen);
  const r = JSON.parse(W.position_info(fen));
  if (infoCache.size > 400) infoCache.delete(infoCache.keys().next().value);
  infoCache.set(fen, r);
  return r;
}
function destsOf(inf) {
  const m = new Map();
  for (const mv of inf.legal || []) {
    if (!m.has(mv.f)) m.set(mv.f, []);
    m.get(mv.f).push({ to: mv.t, u: mv.u, p: mv.p, c: mv.c });
  }
  return m;
}
function replay(startFen, ucis) {
  const r = JSON.parse(W.replay_line(startFen, JSON.stringify(ucis)));
  return r.moves || [];
}
const turnName = (t) => (t === 'b' ? 'Black' : 'White');

function sanHtml(startFen, sans, mine = null, cur = -1) {
  const parts = (startFen || START).split(' ');
  let num = +(parts[5] || 1);
  let turn = parts[1] || 'w';
  let out = '';
  sans.forEach((s, i) => {
    if (turn === 'w') out += `${num}. `;
    else if (i === 0) out += `${num}… `;
    const cls = [mine && mine === turn ? 'mine' : '', i === cur ? 'cur' : ''].filter(Boolean).join(' ');
    out += cls ? `<span class="${cls}">${esc(s)}</span> ` : `${esc(s)} `;
    if (turn === 'b') num++;
    turn = turn === 'w' ? 'b' : 'w';
  });
  return out.trim();
}

function moveListHtml(startFen, moves, curPly) {
  const parts = (startFen || START).split(' ');
  let num = +(parts[5] || 1);
  let turn = parts[1] || 'w';
  let html = '';
  moves.forEach((m, i) => {
    if (turn === 'w') html += `<span class="n">${num}.</span>`;
    else if (i === 0) html += `<span class="n">${num}.</span><span class="muted">…</span>`;
    html += `<button data-ply="${i + 1}" class="${i + 1 === curPly ? 'cur' : ''}">${esc(m.s)}</button>`;
    if (turn === 'b') num++;
    turn = turn === 'w' ? 'b' : 'w';
  });
  return html;
}

function toast(msg, { action = null, onAction = null, ms = 2600 } = {}) {
  const t = $('toast');
  t.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action;
    b.addEventListener('click', () => { clearTimeout(toast.t); t.classList.remove('show', 'act'); onAction?.(); });
    t.append(b);
  }
  t.classList.toggle('act', !!action);
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show', 'act'), action ? Math.max(ms, 7000) : ms);
}

const phoneLayout = matchMedia('(max-width:699px)');
function showStage(opts = {}) {
  const st = document.querySelector('.stage');
  if (!phoneLayout.matches || !st) return;
  if (!document.body.classList.contains('stage-open') && getComputedStyle(st).display !== 'none') return;
  const head = $('stageHead');
  head.querySelector('.stage-title').textContent = opts.title || '';
  head.querySelector('.stage-acts').replaceChildren(...(opts.actions || []).map((a) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = a.label;
    if (a.primary) b.className = 'primary';
    b.addEventListener('click', () => { closeStage(); a.run(); });
    return b;
  }));
  document.body.classList.add('stage-open');
}
function closeStage() { document.body.classList.remove('stage-open'); }

function watchNav() {
  const nav = document.querySelector('.tabs');
  if (!nav) return;
  const root = document.documentElement.style;
  const sync = () => {
    if (!phoneLayout.matches) { root.removeProperty('--nav-space'); return; }
    const h = Math.ceil(nav.getBoundingClientRect().height);
    if (h > 20) root.setProperty('--nav-space', h + 'px');
  };
  if ('ResizeObserver' in window) new ResizeObserver(sync).observe(nav);
  phoneLayout.addEventListener('change', sync);
  addEventListener('orientationchange', sync);
  sync();
}

function copyMoves(start, sans) {
  if (!sans?.length) { toast('No moves to copy yet'); return; }
  copyText(copyableMoves(start, sans), isStandardStart(start) ? 'Moves' : 'Moves (with the starting position)');
}

async function copyText(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied`); return; } catch {}
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  toast(ok ? `${what} copied` : `Couldn't copy here. Select the text and copy it yourself.`);
}

function setSeg(segId, attr, value) {
  const name = $(segId)?.getAttribute('role') === 'tablist' ? 'aria-selected' : 'aria-pressed';
  for (const b of $$(`#${segId} button`)) b.setAttribute(name, String(b.dataset[attr] === value));
}

const TABS = ['setup', 'play', 'pass', 'online', 'review', 'many', 'games', 'puzzles', 'lessons', 'progress', 'trace', 'path'];
const OWN_ORIENT = new Set(['review', 'many', 'games', 'puzzles', 'lessons']);
const orientationFor = (t) => (OWN_ORIENT.has(t) ? S.orient[t] || S.orientation : S.orientation);
let review = null, trainer = null, lessons = null, progress = null, coach = null, library = null, many = null;

function enterPlayMode(mode) {
  const cur = modeOf(S.opp);
  if (S.duel && !S.duel.over && S.duel.kind !== mode) {
    toast('Finish or resign the game first.');
    return pageOf(S.duel.kind);
  }
  if (mode === cur) return pageOf(mode);
  if (cur === 'online') { if (S.duel) online.leave({ seek: false }); else online.stop(); }
  else if (S.duel) match.end();
  S.playGen++;
  bot.stop();
  S.thinking = false;
  S.hint = null;
  if (cur === 'computer') {
    S.cpu = { game: S.game, orientation: S.orientation };
    S.cpuOpp = S.opp;
  }
  if (mode === 'computer') {
    const saved = S.cpu;
    S.cpu = null;
    S.opp = S.cpuOpp || 'engine';
    S.game = saved?.game || null;
    if (saved) S.orientation = saved.orientation;
  } else {
    S.opp = mode;
    newGame(START);
    S.orientation = 'white';
  }
  setSeg('oppSeg', 'opp', S.opp);
  syncOpponent();
  snapshot();
  return pageOf(mode);
}

function setTab(t, { push = true } = {}) {
  if (!TABS.includes(t)) t = 'setup';
  if (PLAY_PAGES[t]) t = enterPlayMode(PLAY_PAGES[t]);
  const pane = PLAY_PAGES[t] ? 'play' : t;
  if (S.tab === 'puzzles' && pane !== 'puzzles') trainer?.onHide();
  S.tab = pane;
  S.page = t;
  document.body.dataset.page = pane;
  document.body.dataset.mode = PLAY_PAGES[t] || '';
  closeStage();
  markTabs(t);
  for (const p of $$('[data-pane]')) p.hidden = p.dataset.pane !== pane;
  if (push && location.hash !== '#' + t) history.replaceState(null, '', '#' + t);
  t = pane;
  if (t === 'play' && !S.game) newGame();
  if (t === 'trace' || t === 'path') loadBook();
  if (t === 'trace') renderTraceTarget();
  if (t === 'path') renderSlots();
  if (t === 'play') { renderCoach(); updateThreat(); coachAfterMove(); }
  if (t === 'review') review?.onShow();
  if (t === 'puzzles') trainer?.onShow();
  if (t === 'lessons') lessons?.onShow();
  if (t === 'progress') progress?.onShow();
  if (t === 'games') library?.onShow();
  if (t === 'many') many?.onShow();
  render();
  if (t === 'play') resumeBot();
  analyze();
}

function markTabs(t) {
  for (const b of $$('#tabs [data-tab]')) {
    if (b.dataset.tab === t) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  for (const g of $$('#tabs .tab-group')) g.classList.toggle('on', !!g.querySelector(`[data-tab="${t}"]`));
}

function closeMenus(except = null) {
  for (const g of $$('#tabs .tab-group')) {
    if (g === except) continue;
    g.querySelector('.tab-menu').hidden = true;
    g.querySelector('.tab-menu-btn').setAttribute('aria-expanded', 'false');
  }
}

function openMenu(g, focus = null) {
  closeMenus(g);
  const menu = g.querySelector('.tab-menu');
  menu.hidden = false;
  g.querySelector('.tab-menu-btn').setAttribute('aria-expanded', 'true');
  const items = [...menu.querySelectorAll('[role=menuitem]')];
  const at = focus === 'last' ? items.length - 1 : focus === 'current' ? Math.max(0, items.findIndex((x) => x.dataset.tab === S.page)) : 0;
  if (focus) items[at]?.focus({ preventScroll: true });
}

function bindMenus() {
  const nav = $('tabs');
  nav.addEventListener('click', (e) => {
    const item = e.target.closest('[data-tab]');
    if (item) { closeMenus(); setTab(item.dataset.tab); return; }
    const btn = e.target.closest('.tab-menu-btn');
    if (!btn) return;
    const g = btn.closest('.tab-group');
    if (g.querySelector('.tab-menu').hidden) openMenu(g, e.detail === 0 ? 'current' : null); else closeMenus();
  });
  nav.addEventListener('keydown', (e) => {
    const g = e.target.closest('.tab-group');
    if (!g) return;
    const menu = g.querySelector('.tab-menu');
    const items = [...menu.querySelectorAll('[role=menuitem]')];
    const i = items.indexOf(document.activeElement);
    const btn = g.querySelector('.tab-menu-btn');
    let handled = true;
    if (e.target === btn && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) openMenu(g, 'current');
    else if (e.target === btn && e.key === 'ArrowUp') openMenu(g, 'last');
    else if (i >= 0 && e.key === 'ArrowDown') items[(i + 1) % items.length].focus({ preventScroll: true });
    else if (i >= 0 && e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length].focus({ preventScroll: true });
    else if (i >= 0 && e.key === 'Home') items[0].focus({ preventScroll: true });
    else if (i >= 0 && e.key === 'End') items[items.length - 1].focus({ preventScroll: true });
    else if (e.key === 'Escape' && !menu.hidden) { closeMenus(); btn.focus({ preventScroll: true }); }
    else if (i >= 0 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const groups = [...$$('#tabs .tab-group')];
      const next = groups[(groups.indexOf(g) + (e.key === 'ArrowRight' ? 1 : groups.length - 1)) % groups.length];
      openMenu(next, 'current');
    } else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  });
  nav.addEventListener('focusout', (e) => { if (!nav.contains(e.relatedTarget)) closeMenus(); });
  document.addEventListener('pointerdown', (e) => { if (!nav.contains(e.target)) closeMenus(); });
}

function render() {
  if (!board) return;
  match?.render();
  board.root?.classList.remove('idle');
  board.setArrows([]);
  board.setBadges([]);
  $('navs').hidden = true;
  const rep = S.replay && S.replay.owner === S.tab ? S.replay : null;
  if (rep) renderReplay(rep);
  else if (S.tab === 'setup') renderSetupBoard();
  else if (S.tab === 'play') renderPlay();
  else if (S.tab === 'review') review.renderBoard();
  else if (S.tab === 'puzzles') trainer.renderBoard();
  else if (S.tab === 'lessons') lessons.renderBoard();
  else if (S.tab === 'games') library.renderBoard();
  else if (S.tab === 'many') many.renderBoard();
  else if (S.tab === 'progress') renderStatic(S.setupFen, 'Set-up position');
  else if (S.tab === 'trace') renderStatic(S.setupFen, 'Target position');
  else if (S.tab === 'path') {
    const fen = S.pathShow === 'A' ? S.A : S.B;
    renderStatic(fen || S.setupFen, fen ? (S.pathShow === 'A' ? 'Position A' : 'Position B') : 'Set-up position');
  }
  board.setOrientation(orientationFor(S.tab));
  updateEvalBar();
  snapshot();
}

function renderStatic(fen, label) {
  const inf = info(fen);
  board.mode = 'view';
  board.setLegal(null);
  board.setMarks({});
  board.setFen(fen, { check: inf.ok ? inf.check : null });
  $('status').textContent = inf.ok ? `${label} · ${turnName(inf.turn)} to move` : label;
}

function setSetupSub(sub) {
  S.setupSub = sub;
  setSeg('setupSeg', 'sub', sub);
  for (const p of $$('[data-subpane]')) p.hidden = p.dataset.subpane !== sub;
  render();
}

function castleAvail(map) {
  return {
    K: map.get('e1') === 'K' && map.get('h1') === 'R',
    Q: map.get('e1') === 'K' && map.get('a1') === 'R',
    k: map.get('e8') === 'k' && map.get('h8') === 'r',
    q: map.get('e8') === 'k' && map.get('a8') === 'r',
  };
}

function composeFen(map) {
  const av = castleAvail(map);
  let c = '';
  for (const k of ['K', 'Q', 'k', 'q']) if (S.edit.castle[k] && av[k]) c += k;
  return `${mapToPlacement(map)} ${S.edit.stm} ${c || '-'} ${S.edit.ep} 0 1`;
}

function setSetupFen(fen, { keepReading = false } = {}) {
  const parts = fen.trim().split(/\s+/);
  const map = placementToMap(parts[0]);
  S.edit.stm = parts[1] === 'b' ? 'b' : 'w';
  const c = parts[2] || '-';
  S.edit.castle = { K: c.includes('K'), Q: c.includes('Q'), k: c.includes('k'), q: c.includes('q') };
  S.edit.ep = parts[3] && parts[3] !== '-' ? parts[3] : '-';
  S.setupFen = `${mapToPlacement(map)} ${S.edit.stm} ${c} ${S.edit.ep} ${parts[4] || 0} ${parts[5] || 1}`;
  if (!keepReading) { S.reading = null; $('readBanner').hidden = true; }
  syncEditControls();
  validateSetup();
}

function epOptions(map, stm) {
  const opts = ['-'];
  for (let f = 0; f < 8; f++) {
    const file = 'abcdefgh'[f];
    if (stm === 'w' && map.get(file + '5') === 'p' && !map.get(file + '6') && !map.get(file + '7')) opts.push(file + '6');
    if (stm === 'b' && map.get(file + '4') === 'P' && !map.get(file + '3') && !map.get(file + '2')) opts.push(file + '3');
  }
  return opts;
}

function syncEditControls() {
  const map = placementToMap(S.setupFen);
  const av = castleAvail(map);
  for (const k of ['K', 'Q', 'k', 'q']) {
    const el = $('c' + k);
    el.disabled = !av[k];
    el.checked = av[k] && S.edit.castle[k];
  }
  setSeg('stmSeg', 'stm', S.edit.stm);
  const sel = $('epSel');
  const opts = epOptions(map, S.edit.stm);
  if (!opts.includes(S.edit.ep)) S.edit.ep = '-';
  sel.innerHTML = opts.map((o) => `<option value="${o}">${o === '-' ? 'None' : o}</option>`).join('');
  sel.value = S.edit.ep;
  if (document.activeElement !== $('fenInput')) $('fenInput').value = S.setupFen;
}

function validateSetup() {
  const inf = info(S.setupFen);
  const msg = $('setupMsg');
  const bad = !inf.ok;
  msg.className = 'msg ' + (bad ? 'bad' : inf.warnings?.length ? 'warn' : '');
  msg.textContent = bad ? inf.error : (inf.warnings || []).join(' ');
  for (const b of $$('[data-goto]')) b.disabled = bad;
  return !bad;
}

function onEdit(map) {
  if (S.reading?.marks) {
    const before = placementToMap(S.setupFen);
    for (const sq of Object.keys(S.reading.marks)) if (before.get(sq) !== map.get(sq)) delete S.reading.marks[sq];
  }
  if (!epOptions(map, S.edit.stm).includes(S.edit.ep)) S.edit.ep = '-';
  S.setupFen = composeFen(map);
  syncEditControls();
  validateSetup();
  board.setMarks(S.reading?.marks || {});
  $('status').textContent = statusForSetup();
  snapshot();
}

function statusForSetup() {
  const inf = info(S.setupFen);
  return inf.ok ? `${turnName(inf.turn)} to move` : 'Not a legal position yet';
}

function renderSetupBoard() {
  board.setLegal(null);
  if (S.setupSub === 'moves' && S.loaded) {
    const { moves, pick, start_fen } = S.loaded;
    const fen = pick === 0 ? start_fen : moves[pick - 1].fen;
    if (fenKey(fen) === fenKey(S.setupFen)) {
      const mv = pick > 0 ? moves[pick - 1].u : null;
      board.mode = 'view';
      board.setMarks({});
      board.setFen(fen, { lastMove: mv ? [mv.slice(0, 2), mv.slice(2, 4)] : null, check: info(fen).check });
      $('status').textContent = statusForSetup();
      return;
    }
  }
  board.mode = S.setupSub === 'edit' ? 'edit' : 'view';
  board.setFen(S.setupFen, { animate: false });
  board.setMarks(S.reading?.marks || {});
  $('status').textContent = statusForSetup() + (S.setupSub === 'moves' && S.loaded ? ' · edited since the moves were loaded; pick a move to go back to the game' : '');
}

function buildPalette() {
  const pal = $('palette');
  const tools = ['K', 'Q', 'R', 'B', 'N', 'P', null, 'k', 'q', 'r', 'b', 'n', 'p', 'x'];
  const names = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
  pal.innerHTML = tools.map((t) => {
    if (t === null) return `<button data-tool="" aria-pressed="true" aria-label="Move pieces" title="Move pieces"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/></svg></button>`;
    if (t === 'x') return `<button data-tool="x" aria-pressed="false" aria-label="Eraser" title="Eraser">✕</button>`;
    const nm = (t === t.toUpperCase() ? 'White ' : 'Black ') + names[t.toUpperCase()];
    return `<button data-tool="${t}" aria-pressed="false" aria-label="${nm}" title="${nm}" style="background-image:url('${pieceSrc(t, myLooks()[t === t.toUpperCase() ? 'w' : 'b'])}')"></button>`;
  }).join('');
  onLooks(() => {
    for (const b of pal.querySelectorAll('button[data-tool]')) {
      const t = b.dataset.tool;
      if (t && t !== 'x') b.style.backgroundImage = `url('${pieceSrc(t, myLooks()[t === t.toUpperCase() ? 'w' : 'b'])}')`;
    }
  });
  pal.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('button');
    if (!b || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const t = b.dataset.tool || null;
    if (t && t !== 'x') {
      const sx = e.clientX, sy = e.clientY, id = e.pointerId;
      const done = () => {
        window.removeEventListener('pointermove', mv);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', done);
      };
      const mv = (ev) => {
        if (ev.pointerId !== id) return;
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
          done();
          if (S.setupSub !== 'edit') setSetupSub('edit');
          board.dragIn(ev, t);
        }
      };
      const up = (ev) => { if (ev.pointerId !== id) return; done(); selectTool(t); };
      window.addEventListener('pointermove', mv);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', done);
    } else selectTool(t);
  });
}
function selectTool(t) {
  board.editTool = board.editTool === t && t ? null : t;
  for (const b of $$('#palette button')) b.setAttribute('aria-pressed', String((b.dataset.tool || null) === board.editTool));
}

function loadMoves() {
  const text = $('movesText').value;
  const msg = $('movesMsg');
  if (!text.trim()) { msg.className = 'msg warn'; msg.textContent = 'Paste some moves, a PGN or a FEN first.'; return false; }
  if (looksLikeGameLink(text)) { $('movesText').value = ''; $('importBox').value = text.trim(); runImport(text.trim()); return false; }
  const r = JSON.parse(W.parse_game(text));
  if (!r.ok) { msg.className = 'msg bad'; msg.textContent = r.error; return false; }
  const fenGiven = !!r.headers?.FEN || /(?:^|\s)[pnbrqkPNBRQK1-8]{1,8}(?:\/[pnbrqkPNBRQK1-8]{1,8}){7}(?:\s|$)/.test(text);
  if (!r.moves.length && !fenGiven) {
    msg.className = 'msg bad';
    msg.textContent = r.error || 'Couldn\'t find any moves or a FEN in that text, so nothing was changed.';
    return false;
  }
  S.loaded = { start_fen: r.start_fen, moves: r.moves, pick: r.moves.length, meta: null, pgn: text, headers: r.headers || {} };
  S.loadedAt = Date.now();
  const n = r.moves.length;
  msg.className = 'msg ' + (r.error ? 'warn' : 'good');
  msg.textContent = (n ? `Loaded ${n} move${n === 1 ? '' : 's'}.` : 'Loaded the position.') + (r.error ? ' ' + r.error : '') + (r.warnings?.length ? ' ' + r.warnings.join(' ') : '');
  $('movesPick').hidden = n === 0;
  $('movesSlider').max = n;
  $('gotoReview').hidden = n === 0;
  pickLoaded(n);
  return true;
}

let importCtl = null;
async function runImport(text, username = null) {
  text = String(text || '').trim();
  const note = $('importNote');
  if (!text) { note.className = 'field-note bad'; note.textContent = 'Paste a game link or type a chess.com username first.'; return; }
  importCtl?.abort();
  const ctl = new AbortController();
  importCtl = ctl;
  $('importGo').disabled = true;
  $('importUserGo').disabled = true;
  $('importList').hidden = true;
  note.className = 'field-note';
  note.textContent = 'Importing…';
  try {
    const r = await importGames(text, { username, signal: ctl.signal, onStatus: (m) => { if (importCtl === ctl) note.textContent = m; } });
    if (importCtl !== ctl) return;
    if (r.needUsername) {
      S.importPending = text;
      $('importUserRow').hidden = false;
      $('importUser').focus({ preventScroll: true });
      note.className = 'field-note warn';
      note.textContent = 'This chess.com link doesn\'t say whose game it is. Type the chess.com username of either player.';
      return;
    }
    S.importPending = null;
    $('importUserRow').hidden = true;
    const who = username || parseImport(text)?.username;
    if (who) rememberName(who);
    if (r.games.length === 1) loadImported(r.games[0]);
    else showImportList(r.games, r.note);
  } catch (err) {
    if (err?.name === 'AbortError' || importCtl !== ctl) return;
    note.className = 'field-note bad';
    note.textContent = err.message;
  } finally {
    if (importCtl === ctl) {
      importCtl = null;
      $('importGo').disabled = false;
      $('importUserGo').disabled = false;
    }
  }
}

const dateText = (d) => (d ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const playersText = (g) => `${g.white}${g.whiteElo ? ` (${g.whiteElo})` : ''} – ${g.black}${g.blackElo ? ` (${g.blackElo})` : ''}`;

function showImportList(games, title) {
  S.importList = games;
  const box = $('importList');
  box.innerHTML = (title ? `<h4>${esc(title)}</h4>` : '') + games.map((g, i) => {
    const bits = [g.result !== '*' ? g.result : null, g.title && g.white === '?' ? null : g.title ? playersText(g) : null, g.speed, dateText(g.date)].filter(Boolean);
    const acc = g.accuracy && (g.accuracy.white != null || g.accuracy.black != null) ? ` · accuracy ${g.accuracy.white?.toFixed(1) ?? '–'} / ${g.accuracy.black?.toFixed(1) ?? '–'}` : '';
    const name = g.title ? `${esc(g.title)}` : esc(playersText(g));
    return `<button data-game="${i}"><span class="who">${name}</span><span class="sub">${esc(bits.join(' · ') + acc)}</span></button>`;
  }).join('');
  box.hidden = false;
  $('importNote').className = 'field-note';
  $('importNote').textContent = `${games.length} game${games.length === 1 ? '' : 's'}: pick one to load it.`;
}

function loadImported(g) {
  const note = $('importNote');
  if (g.rules && g.rules !== 'chess') {
    note.className = 'field-note bad';
    note.textContent = `That's a ${g.rules} game; only standard chess can be loaded.`;
    return;
  }
  $('movesText').value = g.pgn;
  if (!loadMoves() || !S.loaded) {
    note.className = 'field-note bad';
    note.textContent = `Couldn't read the moves of ${playersText(g)}.`;
    return false;
  }
  S.loaded.meta = {
    site: g.site, url: g.url, white: g.white, black: g.black, whiteElo: g.whiteElo, blackElo: g.blackElo,
    year: g.date ? g.date.getFullYear() : null, accuracy: g.accuracy,
  };
  if (g.ply != null && g.ply >= 0 && g.ply <= S.loaded.moves.length) pickLoaded(g.ply);
  const acc = g.accuracy && (g.accuracy.white != null || g.accuracy.black != null) ? ` ${g.site}'s accuracy: White ${g.accuracy.white?.toFixed(1) ?? '–'}, Black ${g.accuracy.black?.toFixed(1) ?? '–'}.` : '';
  note.className = 'field-note';
  note.textContent = `${playersText(g)}, ${[g.result, g.speed, dateText(g.date)].filter(Boolean).join(', ')}.${acc} Pick a position below, then search from it.`;
  $('importList').hidden = true;
  snapshot();
  return true;
}

function openSavedGame(raw, where = 'review', { ply = null, depth = null, evals = null, view = null } = {}) {
  const g = fromChesscom(raw);
  g.site = raw.site || (/lichess\.org/.test(raw.url || '') ? 'lichess' : 'chess.com');
  if (ply != null) g.ply = ply;
  if (g.rules && g.rules !== 'chess') { toast('Only standard chess games can be opened here.'); return; }
  if (!loadImported(g) || !S.loaded?.meta) { toast('Couldn\'t read that game\'s moves.'); return; }
  S.loaded.meta.from = 'games';
  if (where === 'review') {
    setTab('review');
    if (evals && depth && evals.length === S.loaded.moves.length + 1) review.preload(S.loaded.start_fen, S.loaded.moves, evals, depth);
    review.reviewNow('loaded', { depth: evals ? depth : null, view });
  } else { setTab('setup'); setSetupSub('moves'); }
}

function restoreLoaded(text, meta) {
  const r = JSON.parse(W.parse_game(text));
  if (!r.ok || !r.moves.length) return;
  const at = r.moves.findIndex((m) => fenKey(m.fen) === fenKey(S.setupFen));
  S.loaded = { start_fen: r.start_fen, moves: r.moves, pick: at >= 0 ? at + 1 : r.moves.length, meta: meta || null, pgn: text, headers: r.headers || {} };
  S.loadedAt = Date.now();
  $('movesPick').hidden = false;
  $('movesSlider').max = r.moves.length;
  $('movesSlider').value = S.loaded.pick;
  $('movesList').innerHTML = moveListHtml(r.start_fen, r.moves, S.loaded.pick);
  $('gotoReview').hidden = false;
}

function pickLoaded(pick) {
  const L = S.loaded;
  if (!L) return;
  L.pick = Math.max(0, Math.min(L.moves.length, pick));
  $('movesSlider').value = L.pick;
  const fen = L.pick === 0 ? L.start_fen : L.moves[L.pick - 1].fen;
  const parts = L.start_fen.split(' ');
  let label = 'The starting position';
  if (L.pick > 0) {
    const plyFromStart = L.pick - 1 + (parts[1] === 'b' ? 1 : 0);
    const num = +(parts[5] || 1) + Math.floor(plyFromStart / 2);
    const dots = plyFromStart % 2 === 0 ? '.' : '…';
    label = `Position after ${num}${dots} ${L.moves[L.pick - 1].s}`;
  }
  $('movesPickLabel').textContent = label;
  $('movesList').innerHTML = moveListHtml(L.start_fen, L.moves, L.pick);
  setSetupFen(fen);
  render();
}

let visionWorker = null;
let visionSeq = 0;
const visionWait = new Map();
function visionReset(w, error) {
  if (visionWorker !== w) return;
  w.terminate();
  visionWorker = null;
  for (const [, r] of visionWait) r({ ok: false, error });
  visionWait.clear();
}
function vision(type, payload, transfer = []) {
  if (!visionWorker) {
    const w = new Worker(new URL('./vision-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const r = e.data.result;
      visionWait.get(e.data.id)?.(r);
      visionWait.delete(e.data.id);
      if (r && r.ok === false && /unreachable|RuntimeError|out of bounds|memory|wasm/i.test(String(r.error || ''))) visionReset(w, r.error);
    };
    w.onerror = (e) => { e.preventDefault?.(); visionReset(w, 'The screenshot reader stopped. Try again.'); };
    visionWorker = w;
  }
  const w = visionWorker;
  const id = ++visionSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { if (visionWait.has(id)) visionReset(w, 'Reading the screenshot took too long. Try again, or crop it closer to the board.'); }, 90000);
    visionWait.set(id, (r) => { clearTimeout(timer); resolve(r); });
    w.postMessage({ id, type, ...payload }, transfer);
  });
}
function shotPayload() {
  const buf = S.shot.data.data.slice().buffer;
  return [{ buffer: buf, width: S.shot.w, height: S.shot.h }, [buf]];
}

async function loadImageFile(file) {
  if (!file || !file.type.startsWith('image/')) { toast('That file isn\'t an image.'); return; }
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { try { bmp = await createImageBitmap(file); } catch { toast('Couldn\'t open that image.'); return; } }
  const max = 1800;
  const sc = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * sc), h = Math.round(bmp.height * sc);
  const cv = $('shotCanvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  S.shot = { w, h, data: ctx.getImageData(0, 0, w, h), quad: null };
  $('shot').hidden = false;
  $('drop').hidden = true;
  $('quadSvg').setAttribute('viewBox', `0 0 ${w} ${h}`);
  if (S.setupSub !== 'shot') setSetupSub('shot');
  if (S.src === 'screenshot') await findBoard();
  else defaultQuad('Drag the four handles onto the corners of the playing area (not the frame), then press Read position.');
}

function defaultQuad(hint) {
  const { w, h } = S.shot;
  const s = Math.min(w, h) * 0.8;
  const x = (w - s) / 2, y = (h - s) / 2;
  S.shot.quad = { corners: [[x, y], [x + s, y], [x + s, y + s], [x, y + s]] };
  $('shotHint').textContent = hint;
  drawQuad();
}

async function findBoard() {
  if (!S.shot) return;
  if (!FEAT.vision) { defaultQuad('The image reader isn\'t in this build.'); return; }
  $('shotHint').textContent = 'Looking for the board…';
  const [p, tr] = shotPayload();
  const r = await vision('detect', p, tr);
  if (r.ok && r.quad) {
    S.shot.quad = r.quad;
    $('shotHint').textContent = r.confidence > 0.5
      ? 'Found the board. If the outline is off, drag the corners, then press Read position.'
      : 'This might be the board, but I\'m not sure. Drag the corners onto it if needed.';
    drawQuad();
  } else defaultQuad('Couldn\'t find a board automatically. Drag the corners onto it.');
}

function drawQuad() {
  const svg = $('quadSvg');
  const q = S.shot?.quad?.corners;
  if (!q) { svg.innerHTML = ''; return; }
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  let grid = '';
  for (let i = 1; i < 8; i++) {
    const t = i / 8;
    const a = lerp(q[0], q[1], t), b = lerp(q[3], q[2], t);
    const c = lerp(q[0], q[3], t), d = lerp(q[1], q[2], t);
    grid += `<line class="quad-grid" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" vector-effect="non-scaling-stroke"/>`;
    grid += `<line class="quad-grid" x1="${c[0]}" y1="${c[1]}" x2="${d[0]}" y2="${d[1]}" vector-effect="non-scaling-stroke"/>`;
  }
  const r = Math.max(S.shot.w, S.shot.h) / 60;
  svg.innerHTML = `<polygon class="quad" points="${q.map((p) => p.join(',')).join(' ')}" vector-effect="non-scaling-stroke"/>${grid}` +
    q.map((p, i) => `<circle class="handle" data-i="${i}" cx="${p[0]}" cy="${p[1]}" r="${r}" vector-effect="non-scaling-stroke"/>`).join('');
}

function bindQuadDrag() {
  const svg = $('quadSvg');
  svg.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.handle');
    if (!h || !S.shot?.quad) return;
    e.preventDefault();
    const i = +h.dataset.i;
    const rect = svg.getBoundingClientRect();
    const move = (ev) => {
      const x = Math.max(0, Math.min(S.shot.w, ((ev.clientX - rect.left) / rect.width) * S.shot.w));
      const y = Math.max(0, Math.min(S.shot.h, ((ev.clientY - rect.top) / rect.height) * S.shot.h));
      S.shot.quad.corners[i] = [x, y];
      drawQuad();
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
}

async function readBoard() {
  if (!S.shot?.quad) return;
  if (!FEAT.vision) { toast('The image reader isn\'t in this build.'); return; }
  $('shotHint').textContent = 'Reading the pieces…';
  $('readBoard').disabled = true;
  const [p, tr] = shotPayload();
  const learned = store.get('learned.' + S.src, null);
  const r = await vision('read', { ...p, opts: { source: S.src, quad: S.shot.quad, white_at_bottom: null, learned } }, tr);
  $('readBoard').disabled = false;
  if (!r.ok) { $('shotHint').textContent = r.error; return; }
  const res = r.result;
  S.shot.quad = res.quad;
  drawQuad();
  const marks = {};
  const alts = {};
  let unsure = 0;
  for (const s of res.squares) {
    if (s.confidence < 0.75) { marks[s.square] = 'uncertain'; unsure++; }
    if (s.alternatives?.length) alts[s.square] = [s.piece ?? null, ...s.alternatives.map((a) => a.piece ?? null)];
  }
  const map = placementToMap(res.placement);
  const av = castleAvail(map);
  const stm = res.side_to_move_hint || 'w';
  const castle = ['K', 'Q', 'k', 'q'].filter((k) => av[k]).join('') || '-';
  setSetupFen(`${res.placement} ${stm} ${castle} - 0 1`);
  S.reading = { quad: res.quad, whiteAtBottom: res.white_at_bottom, source: S.src, marks, alts };
  S.orientation = res.white_at_bottom ? 'white' : 'black';
  const bits = [];
  bits.push(unsure ? `${unsure} square${unsure === 1 ? '' : 's'} I wasn't sure about ${unsure === 1 ? 'is' : 'are'} outlined. Tap one to cycle through the likely pieces.` : 'Every square read cleanly.');
  if (res.side_to_move_hint) bits.push(`The last-move highlight suggests it's ${turnName(res.side_to_move_hint)}'s turn.`);
  else bits.push('Set whose turn it is below.');
  if (res.orientation_confidence < 0.6) bits.push('I wasn\'t sure which side is at the bottom; use Rotate 180° if the board is upside down.');
  for (const w of res.warnings || []) if (!/low confidence|which side is at the bottom/i.test(w)) bits.push(w);
  bits.push('Fix anything that\'s wrong, then press Teach it my fixes so the next read of this style is better.');
  $('readSummary').textContent = bits.join(' ');
  $('readBanner').hidden = false;
  $('shotHint').textContent = 'Read. Check the board on the left.';
  setSetupSub('edit');
}

function rotateReading() {
  const map = placementToMap(S.setupFen);
  const rot = new Map();
  for (const [sq, p] of map) {
    const [f, r] = sqFR(sq);
    rot.set('abcdefgh'[7 - f] + (8 - r), p);
  }
  const marks = {};
  for (const sq of Object.keys(S.reading?.marks || {})) {
    const [f, r] = sqFR(sq);
    marks['abcdefgh'[7 - f] + (8 - r)] = 'uncertain';
  }
  const av = castleAvail(rot);
  S.edit.castle = { K: av.K, Q: av.Q, k: av.k, q: av.q };
  S.setupFen = composeFen(rot);
  if (S.reading) {
    const alts = {};
    for (const [sq, list] of Object.entries(S.reading.alts || {})) {
      const [f, r] = sqFR(sq);
      alts['abcdefgh'[7 - f] + (8 - r)] = list;
    }
    S.reading.whiteAtBottom = !S.reading.whiteAtBottom; S.reading.marks = marks; S.reading.alts = alts;
  }
  S.orientation = S.orientation === 'white' ? 'black' : 'white';
  syncEditControls();
  validateSetup();
  render();
}

async function learnReading() {
  if (!S.reading || !S.shot) { toast('Read a screenshot first.'); return; }
  const [p, tr] = shotPayload();
  const prev = store.get('learned.' + S.reading.source, null);
  const r = await vision('learn', { ...p, quad: S.reading.quad, whiteAtBottom: S.reading.whiteAtBottom, placement: S.setupFen.split(' ')[0], source: S.reading.source, prev }, tr);
  if (!r.ok) { toast(r.error); return; }
  store.set('learned.' + S.reading.source, r.learned);
  toast('Learned from your fixes. The next read of this style should be better.');
}

function setupHistory() {
  const L = S.loaded;
  if (!L?.moves?.length) return null;
  const at = Math.max(0, Math.min(L.pick ?? L.moves.length, L.moves.length));
  const fen = at ? L.moves[at - 1].fen : L.start_fen;
  return fenKey(fen) === fenKey(S.setupFen) ? { start: L.start_fen, moves: L.moves.slice(0, at) } : null;
}

function newGameFromSetup() {
  const h = setupHistory();
  if (h) newGame(h.start, h.moves);
  else newGame();
}

function newGame(start = S.setupFen, moves = [], ply = moves.length) {
  const inf = info(start);
  if (!inf.ok) { toast(inf.error); return false; }
  coach?.reset();
  S.playGen++;
  bot.stop();
  S.thinking = false;
  S.hint = null;
  S.game = { start: inf.fen, moves: moves.slice(), ply: Math.max(0, Math.min(moves.length, ply)) };
  S.gameAt = Date.now();
  S.coach = null;
  S.threat = null;
  if (vsBot()) S.orientation = S.userColor === 'w' ? 'white' : 'black';
  $('playMsg').textContent = '';
  if (S.tab === 'play') { render(); afterMove(); }
  return true;
}

const gameFen = () => (S.game.ply === 0 ? S.game.start : S.game.moves[S.game.ply - 1].fen);
const lastFen = () => (S.game ? (S.game.moves.length ? S.game.moves[S.game.moves.length - 1].fen : S.game.start) : S.setupFen);

function applyRemoteMove(u, mover) {
  if (!S.game || !S.duel || S.duel.over) return false;
  const fen = lastFen();
  if (info(fen).turn !== mover) return false;
  const r = JSON.parse(W.apply_uci(fen, u));
  if (!r.ok) return false;
  const follow = S.game.ply === S.game.moves.length;
  S.game.moves.push({ u, s: r.san, fen: r.fen });
  if (follow) S.game.ply = S.game.moves.length;
  S.gameAt = Date.now();
  match.moved(mover);
  render();
  afterMove();
  return true;
}
const vsBot = () => S.opp === 'engine' || S.opp === 'maia';

function gameOver(fen) {
  const inf = info(fen);
  if (inf.outcome?.kind === 'checkmate') { const m = mateName(fen); return `Checkmate${m ? `, ${m.phrase}` : ''}. ${turnName(inf.outcome.winner)} wins.`; }
  if (inf.outcome?.kind === 'stalemate') return 'Stalemate. It\'s a draw.';
  if (inf.outcome?.kind === 'insufficient') return 'Draw: neither side can checkmate.';
  if (inf.halfmoves >= 100) return 'Draw by the 50-move rule.';
  const keys = [S.game.start, ...S.game.moves.slice(0, S.game.ply).map((m) => m.fen)].map(fenKey);
  const k = fenKey(fen);
  if (keys.filter((x) => x === k).length >= 3) return 'Draw by threefold repetition.';
  return null;
}

function renderPlay() {
  syncModeBoxes();
  const pane = $('playSetup').closest('[data-pane]');
  if (!S.game) {
    board.mode = 'view';
    board.setLegal(null);
    board.setMarks({});
    board.setFen(S.setupFen, {});
    const why = info(S.setupFen).error;
    $('status').textContent = why ? `The set-up position can't be played: ${why}` : 'Set up a position to play.';
    $('playMoves').innerHTML = '';
    renderPlay.list = '';
    $('playOpening').textContent = '';
    return;
  }
  const started = S.game.moves.length > 0;
  if (started !== pane.classList.contains('started')) $('playSetup').open = !started;
  pane.classList.toggle('started', started);
  const fen = gameFen();
  const inf = info(fen);
  const last = S.game.ply > 0 ? S.game.moves[S.game.ply - 1].u : null;
  const live = S.duel && !S.duel.over;
  const over = (S.duel?.over && S.game.ply === S.game.moves.length ? S.duel.over.text : null) || gameOver(fen);
  if (S.hint && S.hint.fen !== fen) {
    S.hint = null;
    if ($('playMsg').textContent.startsWith('Hint:')) $('playMsg').textContent = '';
  }
  board.mode = 'play';
  board.setMarks({});
  const pk = S.coachOn && !S.duel ? coach?.C.peek : null;
  if (pk) {
    const m = pk.line[pk.k], nx = pk.line[pk.k + 1];
    board.setFen(m.fen, { lastMove: [m.u.slice(0, 2), m.u.slice(2, 4)], check: info(m.fen).check });
    board.setLegal(null);
    board.setArrows(nx ? [{ from: nx.u.slice(0, 2), to: nx.u.slice(2, 4), cls: 'a-main', opacity: 0.55 }] : []);
    $('navs').hidden = false;
    $('status').textContent = `Line: ${sanLine(pk.fen, pk.line, pk.k + 1)}`;
    return;
  }
  if (S.coach && S.coach.fen === fen && !S.duel) {
    const c = S.coach;
    const reply = c.v?.reply?.moves?.[0]?.u;
    board.setFen(c.after, { lastMove: [c.u.slice(0, 2), c.u.slice(2, 4)], check: info(c.after).check });
    board.setLegal(null);
    board.setArrows(c.state === 'warn' && reply ? [{ from: reply.slice(0, 2), to: reply.slice(2, 4), cls: 'a-threat' }] : []);
    $('navs').hidden = false;
    $('status').textContent = c.state === 'warn' ? 'Coach: are you sure?' : 'Coach is looking…';
    return;
  }
  board.setFen(fen, { lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null, check: inf.check });
  const both = S.opp === 'none';
  const lobby = !S.duel && modeOf(S.opp) !== 'computer';
  const userTurn = S.duel ? match.canMove(inf.turn) : both || inf.turn === S.userColor;
  const canNow = S.duel ? userTurn && !over : !over && !S.thinking && userTurn && !lobby;
  board.setLegal(canNow ? { color: S.duel ? inf.turn : both ? 'both' : S.userColor, dests: destsOf(inf), onMove: userMove } : null);
  const arrows = [];
  if (live) {
    board.setArrows([]);
    $('navs').hidden = false;
    const M = S.duel;
    let st;
    if (S.game.ply !== S.game.moves.length) st = 'Looking back. Go to the last move to play.';
    else if (M.paused) st = 'Paused';
    else if (M.kind === 'online') st = inf.turn === M.me ? 'Your move' : `${M.names[inf.turn]} to move`;
    else st = `${turnName(inf.turn)} to move`;
    $('status').textContent = st;
    const list = moveListHtml(S.game.start, S.game.moves, S.game.ply);
    if (renderPlay.list !== list) { renderPlay.list = list; $('playMoves').innerHTML = list; }
    $('playOpening').textContent = '';
    match.render();
    return;
  }
  if (S.hint && S.hint.fen === fen) arrows.push({ from: S.hint.u.slice(0, 2), to: S.hint.u.slice(2, 4), cls: 'a-hint' });
  const bestMove = S.arrowOn && S.analysis?.fen === fen ? bestPlayEval().best : null;
  if (bestMove) arrows.push({ from: bestMove.slice(0, 2), to: bestMove.slice(2, 4), cls: 'a-main', opacity: 0.8 });
  const th = S.threatOn && S.threat?.fen === fen ? S.threat.t : null;
  if (th?.significant) arrows.push({ from: th.u.slice(0, 2), to: th.u.slice(2, 4), cls: 'a-threat' });
  if (S.coachOn && coach?.C.reveal === fen) { const b = coach.bestMove(fen); if (b) arrows.push({ from: b.slice(0, 2), to: b.slice(2, 4), cls: 'a-hint' }); }
  board.setArrows(arrows);
  if (S.coachOn && coach?.C.nudge === fen && coach.C.reveal !== fen) { const b = coach.bestMove(fen); if (b) board.setMarks({ [b.slice(0, 2)]: 'hint' }); }
  $('navs').hidden = false;
  match?.render();
  let status;
  if (lobby && S.opp === 'pass') status = 'Set the clock, then start the game.';
  else if (lobby) status = online?.phase === 'seeking' ? 'Looking for an opponent…' : 'Find an opponent to start a game.';
  else if (over) status = over;
  else if (S.thinking) status = S.opp === 'maia' ? `Maia ${S.maiaElo} is thinking…` : 'Stockfish is thinking…';
  else if (vsBot()) status = inf.turn === S.userColor ? 'Your move' : `${turnName(inf.turn)} to move`;
  else status = `${turnName(inf.turn)} to move`;
  $('status').textContent = status;
  const list = moveListHtml(S.game.start, S.game.moves, S.game.ply);
  if (renderPlay.list !== list) { renderPlay.list = list; $('playMoves').innerHTML = list; }
  const trail = S.openingNames ? openingTrail(S.openingNames, [S.game.start, ...S.game.moves.slice(0, S.game.ply).map((m) => m.fen)]) : [];
  const o = trail[trail.length - 1];
  $('playOpening').textContent = o ? openingText(o) + (o.exact ? '' : ' · out of the named lines') : '';
  $('playOpening').className = 'play-opening' + (o && !o.exact ? ' past' : '');
  const box = $('playMoves');
  const cur = box.querySelector('.cur');
  if (cur) {
    const b = box.getBoundingClientRect();
    const c = cur.getBoundingClientRect();
    if (c.top < b.top || c.bottom > b.bottom) box.scrollTop += c.top - b.top - (b.height - c.height) / 2;
  }
}

function userMove(u) {
  if (S.coachOn && !helpOff() && !S.duel) { coachMove(u); return; }
  commitUserMove(u);
}

function lastMoveInfo() {
  if (!S.game || S.game.ply === 0) return null;
  const m = S.game.moves[S.game.ply - 1];
  const fen = S.game.ply >= 2 ? S.game.moves[S.game.ply - 2].fen : S.game.start;
  return { fen, u: m.u, captured: /x/.test(m.s) };
}

function commitUserMove(u) {
  const mover = info(gameFen()).turn;
  if (S.duel && !match.canMove(mover)) return;
  const r = JSON.parse(W.apply_uci(gameFen(), u));
  if (!r.ok) return;
  S.game.moves.length = S.game.ply;
  S.game.moves.push({ u, s: r.san, fen: r.fen });
  S.gameAt = Date.now();
  S.game.ply++;
  S.hint = null;
  if (S.duel) { match.moved(mover); S.onMoved?.(u, mover); }
  render();
  afterMove();
}

const toMover = (ev, fen) => (info(fen).turn === 'b' ? (ev.mate != null ? { mate: -ev.mate } : { cp: -(ev.cp ?? 0) }) : { ...ev });

async function coachMove(u) {
  const fen = gameFen();
  const r = JSON.parse(W.apply_uci(fen, u));
  if (!r.ok) return;
  const check = { fen, u, san: r.san, after: r.fen, state: 'checking' };
  S.coach = check;
  coach.C.peek = null;
  renderCoach();
  render();
  try {
    const book = await loadBook().catch(() => null);
    const v = await coach.classify(fen, u, { prev: lastMoveInfo(), book, names: S.openingNames, prevLoss: coach.C.them?.verdict?.drop || 0 });
    if (S.coach !== check) return;
    if (vsBot() && MOVE_ERRORS.has(v.kind) && v.drop >= 0.12) {
      Object.assign(check, { state: 'warn', v });
      renderCoach();
      render();
      return;
    }
    S.coach = null;
    coach.C.verdict = v;
    commitUserMove(u);
    renderCoach();
  } catch {
    if (S.coach !== check) return;
    S.coach = null;
    commitUserMove(u);
    renderCoach();
  }
}

function coachState() {
  const fen = gameFen();
  const inf = info(fen);
  const both = !vsBot();
  const me = both ? inf.turn : S.userColor;
  const myTurn = !gameOver(fen) && !S.thinking && (both || inf.turn === S.userColor);
  const lm = lastMoveInfo();
  return { pending: S.coach, fen, me, myTurn, both, prev: lm ? { fen: lm.fen, u: lm.u } : null };
}

function renderCoach() {
  const box = $('coachBox');
  if (S.tab !== 'play' || !S.coachOn || !S.game) { box.hidden = true; return; }
  box.hidden = false;
  const st = coachState();
  box.className = 'coach' + (S.coach?.state === 'warn' ? ' warn' : '');
  const html = coach.html(st);
  if (renderCoach.html !== html || !box.firstChild) { renderCoach.html = html; box.innerHTML = html; }
}

function coachAfterMove() {
  if (!S.coachOn || S.tab !== 'play' || !S.game || S.duel) return;
  const st = coachState();
  if (st.myTurn) coach.prepare(st.fen);
}

function coachOpponentMoved(fenBefore, u, fenAfter) {
  if (!S.coachOn) return;
  const prevUser = S.game.ply >= 2 ? { fen: S.game.ply >= 3 ? S.game.moves[S.game.ply - 3].fen : S.game.start, u: S.game.moves[S.game.ply - 2].u, captured: /x/.test(S.game.moves[S.game.ply - 2].s) } : null;
  loadBook().catch(() => null).then((book) => coach.opponentMoved(fenBefore, u, fenAfter, { prev: prevUser, book, names: S.openingNames, prevLoss: coach.C.verdict?.drop || 0 }));
}

async function updateThreat() {
  const note = $('threatNote');
  const on = S.threatOn && S.tab === 'play' && S.game && !(S.replay && S.replay.owner === 'play') && !helpOff();
  if (!on) { note.hidden = true; S.threat = null; return; }
  const fen = gameFen();
  const inf = info(fen);
  const mine = S.opp === 'none' || inf.turn === S.userColor;
  if (!mine || gameOver(fen)) { note.hidden = true; return; }
  if (S.threat?.fen === fen) { note.hidden = !S.threat.loading && !note.textContent; return; }
  S.threat = { fen, t: null, loading: true };
  note.hidden = false;
  note.className = 'field-note';
  note.textContent = 'Looking for threats…';
  try {
    const t = await threatOf(fen, { info, replay });
    if (S.threat?.fen !== fen) return;
    S.threat = { fen, t, loading: false };
    note.className = 'field-note' + (t?.significant ? ' on' : '');
    note.textContent = t?.significant ? t.text : 'No real threat right now.';
    if (S.tab === 'play') renderPlay();
  } catch {
    if (S.threat?.fen === fen) { S.threat = null; note.textContent = ''; note.hidden = true; }
  }
}

function botsTurn() {
  if (!S.game || !vsBot()) return false;
  const fen = gameFen();
  return !gameOver(fen) && info(fen).turn !== S.userColor && S.game.ply === S.game.moves.length && !S.coach;
}

function resumeBot() {
  if (S.tab === 'play' && !S.thinking && botsTurn()) engineMove();
}

function afterMove() {
  if (!S.game || S.tab !== 'play') return;
  resumeBot();
  analyze();
  updateThreat();
  coachAfterMove();
  renderCoach();
}

function engineMove() {
  if (S.opp === 'maia') { maiaPlay(); return; }
  const gen = ++S.playGen;
  const fen = gameFen();
  const lv = LEVELS[S.level];
  S.thinking = true;
  render();
  bot.go(fen, { ...levelLimits(S.level, S.think), options: lv.opts }).then((r) => {
    if (gen !== S.playGen) return;
    S.thinking = false;
    if (!r.best || !S.game || gameFen() !== fen || S.game.ply !== S.game.moves.length) { render(); return; }
    const res = JSON.parse(W.apply_uci(fen, r.best));
    if (!res.ok) { render(); return; }
    S.game.moves.length = S.game.ply;
    S.game.moves.push({ u: r.best, s: res.san, fen: res.fen });
    S.gameAt = Date.now();
    S.game.ply++;
    coachOpponentMoved(fen, r.best, res.fen);
    render();
    analyze();
    updateThreat();
    coachAfterMove();
  }).catch((err) => {
    if (gen !== S.playGen || err?.message === 'cancelled') return;
    S.thinking = false;
    $('playMsg').className = 'msg bad';
    $('playMsg').textContent = 'Stockfish couldn\'t start: ' + err.message;
    render();
  });
}

async function maiaPlay() {
  const gen = ++S.playGen;
  const fen = gameFen();
  const history = [S.game.start, ...S.game.moves.slice(0, S.game.ply).map((m) => m.fen)];
  S.thinking = true;
  render();
  try {
    const r = await maiaMove(S.maiaElo, { history, legal: info(fen).legal.map((m) => m.u) });
    if (gen !== S.playGen) return;
    S.thinking = false;
    if (!S.game || gameFen() !== fen || S.game.ply !== S.game.moves.length) { render(); return; }
    const res = r.move && JSON.parse(W.apply_uci(fen, r.move));
    if (!res?.ok) { render(); return; }
    S.game.moves.length = S.game.ply;
    S.game.moves.push({ u: r.move, s: res.san, fen: res.fen });
    S.gameAt = Date.now();
    S.game.ply++;
    coachOpponentMoved(fen, r.move, res.fen);
    render();
    analyze();
    updateThreat();
    coachAfterMove();
  } catch (err) {
    if (gen !== S.playGen) return;
    S.thinking = false;
    $('playMsg').className = 'msg bad';
    $('playMsg').textContent = err.message;
    render();
  }
}

function takeback() {
  if (S.duel) { match.request('takeback'); return; }
  if (S.coach) { S.coach = null; renderCoach(); render(); return; }
  coach.reset();
  if (!S.game || !S.game.moves.length) return;
  S.playGen++;
  bot.stop();
  S.thinking = false;
  let n = 1;
  if (vsBot()) {
    const turnAtEnd = info(gameFen()).turn;
    n = turnAtEnd === S.userColor ? 2 : 1;
  }
  S.game.moves.length = Math.max(0, S.game.ply - n);
  S.gameAt = Date.now();
  S.game.ply = S.game.moves.length;
  render();
  afterMove();
}

async function hint() {
  if (!S.game || helpOff()) return;
  const fen = gameFen();
  const show = (u) => {
    const mv = info(fen).legal.find((m) => m.u === u);
    S.hint = { fen, u };
    $('playMsg').className = 'msg muted';
    $('playMsg').textContent = `Hint: ${mv ? mv.s : u}`;
    render();
  };
  const known = S.analysis?.fen === fen ? bestPlayEval() : null;
  if (known?.best && (known.source !== 'engine' || (S.analysis.info?.depth || 0) >= 16)) { show(known.best); return; }
  $('playMsg').className = 'msg muted';
  $('playMsg').textContent = 'Thinking about a hint…';
  try {
    const r = await analyst.go(fen, { movetime: 1200 });
    if (!r.best || !S.game || gameFen() !== fen) { $('playMsg').textContent = ''; return; }
    show(r.best);
  } catch (err) { $('playMsg').textContent = err?.message === 'cancelled' ? '' : 'Stockfish couldn\'t start: ' + err.message; }
  if (S.analysis) S.analysis.running = false;
  analyze();
}

function analyze() {
  const want = S.tab === 'play' && S.game && (S.evalOn || S.arrowOn || S.linesOn) && !(S.replay && S.replay.owner === 'play') && !helpOff();
  $('engineLines').hidden = !(S.tab === 'play' && S.linesOn);
  if (!want) { analyst.stop(); updateEvalBar(); renderEngineInfo(); renderCloud(); return; }
  const fen = gameFen();
  if (gameOver(fen)) { analyst.stop(); S.analysis = { fen, ev: terminalEval(fen), best: null, lines: [] }; S.cloud = null; renderCloud(); updateEvalBar(); renderEngineInfo(); return; }
  if (S.analysis?.fen === fen && S.analysis.running) return;
  const es = engineSettings();
  const a = { fen, ev: null, best: null, lines: [], running: true, info: null };
  S.analysis = a;
  lookupCloud(fen);
  const legal = info(fen).legal;
  let lastDraw = 0;
  const limits = es.depth ? { depth: es.depth } : { infinite: true };
  analyst.go(fen, { ...limits, multipv: S.linesOn ? es.lines : 1 }, (inf, lines) => {
    if (S.analysis !== a) return;
    a.ev = { cp: lines[0]?.cp, mate: lines[0]?.mate };
    a.best = lines[0]?.pv?.[0] || null;
    a.lines = lines;
    if ((inf.multipv || 1) === 1) a.info = inf;
    const now = performance.now();
    if (now - lastDraw > 150) { lastDraw = now; drawAnalysis(legal); }
  }).then(() => {
    if (S.analysis !== a) return;
    a.running = false;
    drawAnalysis(legal);
  }).catch((err) => {
    if (S.analysis !== a) return;
    a.running = false;
    $('playMsg').className = 'msg bad';
    $('playMsg').textContent = 'Stockfish couldn\'t start: ' + (err?.message || err);
  });
}

function terminalEval(fen) {
  const inf = info(fen);
  if (inf.outcome?.kind === 'checkmate') return { mate: inf.outcome.winner === 'w' ? 1 : -1 };
  return { cp: 0 };
}

function drawAnalysis(legal) {
  updateEvalBar();
  renderEngineInfo();
  if (S.tab !== 'play') return;
  if (S.arrowOn) renderPlay();
  if (S.linesOn) {
    const fen = S.analysis.fen;
    $('engineLines').innerHTML = (S.analysis.lines || []).map((l) => {
      const sans = replay(fen, (l.pv || []).slice(0, 8)).map((m) => m.s);
      return `<div><b>${esc(formatEval(l))}</b><span>${esc(sanHtml(fen, sans).replace(/<[^>]+>/g, ''))}</span></div>`;
    }).join('');
    void legal;
  }
}

function updateEvalBar() {
  const bar = $('evalbar');
  let ev = null;
  if (S.replay && S.replay.owner === S.tab) {
    const g = findGame(S.replay);
    ev = g?.grade?.evals?.[S.replay.ply] || null;
  } else if (S.tab === 'play' && S.game && S.evalOn && !helpOff() && S.analysis?.fen === gameFen()) ev = bestPlayEval().ev;
  else if (S.tab === 'review') ev = review?.currentEval() || null;
  bar.classList.toggle('off', !ev);
  const orientation = orientationFor(S.tab);
  bar.classList.toggle('flip', orientation === 'black');
  const w = ev ? winPct(ev) : 50;
  bar.querySelector('.fill').style.height = `${w}%`;
  const label = ev ? formatEval(ev) : '';
  const whiteAhead = w >= 50;
  const lo = bar.querySelector('.lo'), hi = bar.querySelector('.hi');
  const whiteEnd = orientation === 'black' ? hi : lo;
  const blackEnd = orientation === 'black' ? lo : hi;
  whiteEnd.textContent = whiteAhead ? label : '';
  blackEnd.textContent = whiteAhead ? '' : label;
  whiteEnd.style.color = '#2b2e33';
  blackEnd.style.color = '#f1f1ef';
}

function bestPlayEval() {
  const a = S.analysis;
  const c = S.cloud && S.cloud.fen === a?.fen ? S.cloud : null;
  if (c?.tb) return { ev: tablebaseEval(c.tb, c.fen), best: c.tb.moves[0]?.uci || null, source: 'tablebase' };
  if (c?.ce?.lines?.length && (c.ce.depth || 0) > (a?.info?.depth || 0)) {
    const l = c.ce.lines[0];
    return { ev: { cp: l.cp, mate: l.mate }, best: l.pv[0] || null, source: 'cloud' };
  }
  return { ev: a?.ev || null, best: a?.best || null, source: 'engine' };
}

const short = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + 'G' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n));

function renderEngineInfo() {
  const el = $('engineInfo');
  const on = S.tab === 'play' && S.game && (S.evalOn || S.arrowOn || S.linesOn) && S.analysis && !helpOff();
  if (!on) { el.textContent = ''; return; }
  const b = analyst.build;
  const inf = S.analysis.info;
  const parts = [`Stockfish 19 ${b ? BUILDS[b.net].label : ''}`.trim()];
  if (b?.threads > 1) parts.push(`${b.threads} threads`);
  if (inf?.depth != null) parts.push(`depth ${inf.depth}${inf.seldepth > inf.depth ? '/' + inf.seldepth : ''}${engineSettings().depth ? '' : ' (no limit)'}`);
  if (inf?.nodes) parts.push(`${short(inf.nodes)} nodes`);
  if (inf?.nps) parts.push(`${short(inf.nps)} nodes/s`);
  if (!S.analysis.running && inf?.depth != null) parts.push('done');
  el.textContent = parts.join(' · ');
}

let cloudCtl = null;
async function lookupCloud(fen) {
  cloudCtl?.abort();
  cloudCtl = null;
  const es = engineSettings();
  if (S.cloud?.fen !== fen) S.cloud = null;
  renderCloud();
  if (!es.cloud) return;
  const ctl = new AbortController();
  cloudCtl = ctl;
  await new Promise((r) => setTimeout(r, 300));
  if (ctl.signal.aborted || !S.game || gameFen() !== fen) return;
  const lines = Math.max(1, S.linesOn ? es.lines : 1);
  const tb = pieceCount(fen) <= 7 ? await tablebase(fen, ctl.signal) : null;
  const ce = tb ? null : await cloudEval(fen, lines, ctl.signal);
  if (ctl.signal.aborted || !S.game || gameFen() !== fen) return;
  S.cloud = tb || ce ? { fen, tb, ce } : null;
  renderCloud();
  updateEvalBar();
  if (S.arrowOn && S.tab === 'play') renderPlay();
}

function renderCloud() {
  const box = $('cloudBox');
  const c = S.cloud;
  const show = S.tab === 'play' && S.game && c && c.fen === gameFen() && (S.evalOn || S.arrowOn || S.linesOn) && !helpOff();
  box.hidden = !show;
  if (!show) { box.innerHTML = ''; return; }
  if (c.tb) {
    const tb = c.tb;
    const good = tb.moves.filter((m) => m.category === tb.moves[0].category).slice(0, 4);
    const dtz = (m) => (m.dtm ? ` (mate in ${Math.ceil((Math.abs(m.dtm) + 1) / 2)})` : m.dtz ? ` (DTZ ${Math.abs(m.dtz) + 1})` : '');
    box.innerHTML = `<h4>Endgame tablebase · perfect play</h4><div class="tb">${esc(tablebaseText(tb, c.fen))}</div>`
      + (good.length ? `<div class="lines"><div><b>${{ loss: 'Wins', draw: 'Draws' }[good[0].category] || 'Best'}</b><span>${good.map((m) => esc(m.san) + dtz(m)).join(', ')}</span></div></div>` : '');
    return;
  }
  const ce = c.ce;
  const rows = ce.lines.slice(0, S.linesOn ? engineSettings().lines : 1).map((l) => {
    const sans = replay(c.fen, l.pv.slice(0, 10)).map((m) => m.s);
    return `<div><b>${esc(formatEval(l))}</b><span>${esc(sanHtml(c.fen, sans).replace(/<[^>]+>/g, ''))}</span></div>`;
  }).join('');
  box.innerHTML = `<h4>Lichess cloud analysis · depth ${esc(ce.depth)}${ce.knodes ? ' · ' + short(ce.knodes * 1000) + ' nodes' : ''}</h4><div class="lines">${rows}</div>`;
}

function syncModeBoxes() {
  $('passOpts').hidden = S.opp !== 'pass' || !!S.duel;
  $('onlineOpts').hidden = S.opp !== 'online' || !!S.duel;
  $('playTitle').textContent = S.opp === 'pass' ? 'Pass and play' : S.opp === 'online' ? 'Online' : 'Play the computer';
}

function syncOpponent() {
  $('engineOpts').hidden = !vsBot();
  syncModeBoxes();
  if (S.opp === 'online') online?.render();
  const maia = S.opp === 'maia';
  $('sfOpts').hidden = maia;
  $('maiaOpts').hidden = !maia;
  $('maiaElo').value = String(S.maiaElo);
  syncPlaySummary();
}

function syncPlaySummary() {
  const you = `you're ${S.userColor === 'b' ? 'Black' : 'White'}`;
  const lv = LEVELS[S.level] || LEVELS[3];
  const pace = S.think && !lv.fixed ? ` · ${S.think / 1000} s a move` : '';
  $('playSummary').textContent = S.opp === 'none' ? 'Both sides yourself'
    : S.opp === 'maia' ? `Human-like ${S.maiaElo} · ${you}`
      : `${lv.full ? 'Stockfish at full strength' : `Stockfish ${lv.label}`} · ${you}${pace}`;
}

function syncLevel() {
  const lv = LEVELS[S.level] || LEVELS[3];
  $('levelOut').textContent = lv.label;
  $('thinkTime').disabled = !!lv.fixed;
  const t = S.think ? (S.think < 1000 ? `${S.think / 1000} s` : `${S.think / 1000} s`) : null;
  let note;
  if (lv.fixed) note = 'A beginner level: Stockfish looks only a few moves ahead and makes human-like mistakes.';
  else if (lv.full) note = `Stockfish at full strength, thinking ${t || '1.5 s'} a move${engineSettings().net === 'full' ? ' with the full network' : ''}. For the strongest play, pick the full network and more threads in the engine settings.`;
  else note = `Stockfish limits itself to about ${lv.elo} Elo, thinking ${t || '1 s'} a move.`;
  $('levelNote').textContent = note;
  syncPlaySummary();
}

function autoSearchEngines() {
  return Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 3));
}

function searchPlan({ net = engineSettings().searchNet, count = engineSettings().searchEngines, hash = 32 } = {}) {
  return planSearch({ net, count, auto: autoSearchEngines(), hash });
}

const wake = { lock: null, owners: new Set() };
async function syncWake() {
  try {
    if (wake.owners.size && !wake.lock && navigator.wakeLock && document.visibilityState === 'visible') {
      const lock = await navigator.wakeLock.request('screen');
      if (!wake.owners.size) { lock.release().catch(() => {}); return; }
      wake.lock = lock;
      lock.addEventListener?.('release', () => { if (wake.lock === lock) wake.lock = null; });
    } else if (!wake.owners.size && wake.lock) {
      const lock = wake.lock;
      wake.lock = null;
      await lock.release();
    }
  } catch { wake.lock = null; }
}
function keepAwake(owner, on) {
  if (on) wake.owners.add(owner); else wake.owners.delete(owner);
  syncWake();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncWake(); });

function applySearchSettings() {
  const nodes = gradeNodes();
  if (evalCache.nodes !== nodes) { evalCache.clear(); evalCache.nodes = nodes; }
  const net = engineSettings().searchNet;
  if (grader.engine.build && grader.engine.build.net !== net && !grader.engine.build.fellBack) grader.engine.terminate();
}

function renderEngineChip() {
  const s = engineSettings();
  const d = S.download;
  const el = $('engineChip');
  if (d && !d.done && d.total) {
    el.innerHTML = `Loading Stockfish <span class="pct">${Math.floor((d.loaded / d.total) * 100)}%</span>`;
    return;
  }
  const b = analyst.build;
  const net = b?.net || s.net;
  const threads = b ? b.threads : 1;
  el.textContent = `Stockfish 19 ${BUILDS[net].label}${threads > 1 ? ` · ${threads} threads` : ''}`;
}

async function syncEngineDialog() {
  const s = engineSettings();
  const a = await engineAvailability();
  setSeg('netSeg', 'net', s.net);
  const fullBtn = $('netSeg').querySelector('[data-net="full"]');
  fullBtn.disabled = !a.full;
  const mb = (n) => Math.round(n / 1048576);
  $('netNote').textContent = !a.full
    ? (a.local ? 'The full network isn\'t on this server (fetch-stockfish.sh was run with --lite-only).'
      : 'The full network needs the site\'s own copy of Stockfish (fetch-stockfish.sh, which the GitHub Pages workflow runs). This copy loads Stockfish from a CDN, which only offers the lite build.')
    : s.net === 'full'
      ? `The official network: the strongest Stockfish. It downloads once (${mb(BUILDS.full.bytes.single)} MB) and is then kept in this browser; each running engine uses about 200 MB of memory.`
      : 'Lite loads at once and plays far above any human. Full NNUE is the official network, the strongest Stockfish.';
  const net = s.net === 'full' && a.full ? 'full' : 'lite';
  const multi = a.multi[net];
  const threads = $('threads');
  threads.max = String(Math.max(1, a.cores));
  threads.value = String(Math.min(s.threads, a.cores));
  threads.disabled = !multi;
  $('threadsOut').textContent = multi ? String(Math.min(s.threads, a.cores)) : '1';
  $('isolateRow').hidden = !a.local || a.isolated;
  $('isolate').checked = s.isolate;
  $('threadsNote').textContent = multi
    ? `This device has ${a.cores} cores. More threads search deeper in the same time; leave one or two for the page.`
    : a.isolated ? 'The multi-threaded build isn\'t on this server.'
      : !a.local ? 'Several threads need the site\'s own copy of Stockfish and a cross-origin isolated page.'
        : s.isolate ? 'This browser didn\'t make the page cross-origin isolated, so Stockfish runs on one thread here.'
          : 'Several threads need the page to be cross-origin isolated. Tick the box below; the page reloads once.';
  $('hash').value = String(s.hash);
  $('anaDepth').value = String(s.depth);
  $('anaLines').value = String(s.lines);
  $('cloudOn').checked = s.cloud;
  setSeg('gradeSeg', 'grade', s.grade);
  const g = GRADES[s.grade];
  $('gradeNote').textContent = `Each position is searched ${fmt(g.nodes)} nodes deep: ${g.note}.`;
  $('searchNet').value = s.searchNet === 'full' && a.full ? 'full' : 'lite';
  $('searchNet').querySelector('[value="full"]').disabled = !a.full;
  const sel = $('searchEngines');
  const plan = await searchPlan({ count: 0 });
  const opts = [`<option value="0">Automatic (${plan.k}${plan.threads > 1 ? ` × ${plan.threads} threads` : ''})</option>`];
  for (let n = 1; n <= Math.max(1, a.cores - 1); n++) opts.push(`<option value="${n}">${n}</option>`);
  sel.innerHTML = opts.join('');
  sel.value = String(Math.min(s.searchEngines, Math.max(1, a.cores - 1)) || 0);
  renderEngineChip();
}

function bindEngineDialog() {
  const dlg = $('engineDialog');
  $('engineBtn').addEventListener('click', async () => { await syncEngineDialog(); dlg.showModal(); });
  $('engineClose').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  const set = (patch) => { updateEngineSettings(patch); syncEngineDialog(); };
  $('netSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-net]'); if (b && !b.disabled) set({ net: b.dataset.net }); });
  $('threads').addEventListener('input', (e) => { $('threadsOut').textContent = e.target.value; });
  $('threads').addEventListener('change', (e) => set({ threads: +e.target.value }));
  $('isolate').addEventListener('change', (e) => {
    updateEngineSettings({ isolate: e.target.checked });
    $('engineStatus').className = 'msg muted';
    $('engineStatus').textContent = 'Reloading the page…';
    snapshot();
    setTimeout(() => location.reload(), 450);
  });
  $('hash').addEventListener('change', (e) => set({ hash: +e.target.value }));
  $('anaDepth').addEventListener('change', (e) => set({ depth: +e.target.value }));
  $('anaLines').addEventListener('change', (e) => set({ lines: +e.target.value }));
  $('cloudOn').addEventListener('change', (e) => set({ cloud: e.target.checked }));
  $('gradeSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-grade]'); if (b) set({ grade: b.dataset.grade }); });
  $('searchNet').addEventListener('change', (e) => set({ searchNet: e.target.value }));
  $('searchEngines').addEventListener('change', (e) => set({ searchEngines: +e.target.value }));

  onEngineSettings((s, ch) => {
    if ('net' in ch || 'threads' in ch || 'hash' in ch) {
      S.playGen++;
      bot.terminate();
      analyst.terminate();
      S.thinking = false;
      if (S.analysis) S.analysis.running = false;
      if (S.tab === 'play' && S.game) { render(); afterMove(); }
    } else if ('depth' in ch || 'lines' in ch || 'cloud' in ch) {
      if (S.analysis) S.analysis.running = false;
      analyst.stop();
      if (S.tab === 'play' && S.game) analyze();
    }
    if ('net' in ch) syncLevel();
    renderEngineChip();
  });
  onEngineDownload((p) => {
    if (p.memory) {
      toast('This device is short on memory, so some of the analysis uses the lite network.', { ms: 5000 });
      return;
    }
    if (p.failed) {
      S.download = null;
      toast(`The full Stockfish network couldn't start here (${whyFull(p.failed)}), so the lite one is running. It tries again in a few minutes.`, { ms: 6000 });
      $('engineStatus').className = 'msg bad';
      $('engineStatus').textContent = `The full network couldn't start (${p.failed}). Lite is running instead.`;
    } else {
      S.download = p.done ? null : p;
      if (dlg.open) {
        $('engineStatus').className = 'msg muted';
        $('engineStatus').textContent = p.done ? 'The full network is loaded.' : `Downloading the full network: ${Math.round(p.loaded / 1048576)} of ${Math.round(p.total / 1048576)} MB.`;
      }
      if (!p.done && S.tab === 'play') {
        $('engineInfo').textContent = `Downloading the full Stockfish network: ${Math.round(p.loaded / 1048576)} of ${Math.round(p.total / 1048576)} MB (only the first time)…`;
      }
    }
    renderEngineChip();
  });
}

function solverWorker() {
  return new Worker(new URL('./solver-worker.js', import.meta.url), { type: 'module' });
}

function workerCall(owner, msg, onProgress) {
  const w = solverWorker();
  S.workers[owner].push(w);
  return new Promise((resolve) => {
    w.onmessage = (e) => {
      if (e.data.type === 'progress') onProgress?.(e.data.progress);
      else { resolve(e.data.result); w.terminate(); S.workers[owner] = S.workers[owner].filter((x) => x !== w); }
    };
    w.onerror = (e) => { resolve({ ok: false, error: e.message || 'The solver crashed.' }); w.terminate(); };
    w.__resolve = resolve;
    w.postMessage({ id: 1, ...msg });
  });
}

function stopSearch(owner, { silent = false } = {}) {
  S.guides[owner]?.stop();
  S.guides[owner] = null;
  for (const w of S.workers[owner]) { w.terminate(); w.__resolve?.({ ok: false, stopped: true }); }
  S.workers[owner] = [];
  const run = S.results[owner];
  if (run && run.status === 'searching' && !silent) { run.status = 'stopped'; renderResults(owner); gradeRun(run); }
}

const MAX_SEARCH_MS = 12 * 3600 * 1000;
const UNIT = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)?(?![a-z])/g;

function parseSearchTime(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  let ms;
  const clock = /^(\d+):([0-5]?\d)(?::([0-5]?\d))?$/.exec(t);
  if (clock) {
    const [a, b, c] = [clock[1], clock[2], clock[3]].map((x) => (x == null ? null : +x));
    ms = (c == null ? a * 60 + b : a * 3600 + b * 60 + c) * 1000;
  } else {
    if (t.replace(UNIT, '').replace(/\band\b|[\s,]/g, '')) return null;
    ms = 0;
    for (const [, n, u = 's'] of t.matchAll(UNIT)) ms += parseFloat(n) * (u[0] === 'h' ? 3600000 : u[0] === 'm' ? 60000 : 1000);
  }
  ms = Math.round(ms);
  return ms >= 5000 && ms <= MAX_SEARCH_MS ? ms : null;
}

function durationText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return [h && `${h} h`, m && `${m} min`, (r || (!h && !m)) && `${r} s`].filter(Boolean).join(' ');
}

function pliesFromFen(fen) {
  const p = fen.split(' ');
  const n = +(p[5] || 1);
  const ply = 2 * (n - 1) + (p[1] === 'b' ? 1 : 0);
  return ply > 1 ? ply : null;
}

async function runSearch(owner) {
  const isPath = owner === 'path';
  if (!FEAT.retro) { toast('The solver isn\'t in this build.'); return; }
  const start = isPath ? S.A : null;
  const target = isPath ? S.B : S.setupFen;
  if (isPath && (!S.A || !S.B)) { toast('Set both A and B first.'); return; }
  const ti = info(target);
  if (!ti.ok) { toast(ti.error); return; }
  if (start && !info(start).ok) { toast(info(start).error); return; }
  const timeBox = $(isPath ? 'pathTime' : 'traceTime');
  const time = parseSearchTime(timeBox.value);
  if (time == null) {
    timeBox.setAttribute('aria-invalid', 'true');
    toast('Search time: type seconds (45), or add a unit (45s, 2m, 1h 30m), or use 2:30. Between 5 seconds and 12 hours.');
    timeBox.focus({ preventScroll: true });
    return;
  }
  timeBox.removeAttribute('aria-invalid');
  stopSearch(owner, { silent: true });
  grader.cancel(owner);
  applySearchSettings();
  if (S.replay?.owner === owner) S.replay = null;
  const mode = isPath ? S.pathMode : S.traceMode;
  const opts = isPath ? { ignore_side_to_move: S.ignoreStm, pieces_anywhere: S.match === 'loose' } : {};
  const t0 = performance.now();
  const run = {
    owner, start: start ? info(start).fen : START, target: ti.fen, mode, opts, time,
    games: [], reach: null, reports: {}, progress: {}, status: 'checking', sort: 'grade', error: null,
    side: isPath ? S.side : null, t0, deadline: t0 + time, masters: null, nextGid: 0,
  };
  S.results[owner] = run;
  $(owner + 'Run').disabled = true;
  $(owner + 'Stop').hidden = false;
  render();
  renderResults(owner);

  if (owner === 'trace') addYourGame(run);
  const chk = await workerCall(owner, { type: 'check', start, target: run.target, opts });
  if (S.results[owner] !== run) return;
  if (!chk.ok) { finishRun(run, chk.stopped ? 'stopped' : 'error', chk.error); return; }
  run.reach = chk.reachability;
  if (!run.reach.possible) { finishRun(run, 'impossible'); return; }
  run.status = 'searching';
  renderResults(owner);
  const masters = !isPath && fenKey(run.start) === fenKey(START) ? lookupMasters(run) : null;
  const lichessGames = !isPath && fenKey(run.start) === fenKey(START) && lichessSession() ? lookupLichessGames(run) : null;
  const guided = mode !== 'shortest' && FEAT.guide;
  const guidedRun = guided ? runGuided(run) : null;
  const share = (f, lo, hi) => Math.round(Math.max(lo, Math.min(hi, time * f)));
  const plan = [];
  if (mode !== 'realistic') plan.push(['shortest', guided ? share(0.2, 3000, 90000) : time]);
  if (mode !== 'shortest') plan.push(['realistic', guided ? share(0.12, 3000, 45000) : time]);
  await Promise.all(plan.map(async ([m, ms]) => {
    const req = { start_fen: start ? run.start : null, target_fen: run.target, mode: m, max_solutions: 20, time_limit_ms: ms, match_opts: opts };
    const res = await workerCall(owner, { type: 'solve', req }, (p) => {
      if (S.results[owner] !== run) return;
      run.progress[m] = p;
      if (p.new_solutions?.length) addGames(run, p.new_solutions, m);
      throttledResults(owner);
    });
    if (S.results[owner] !== run) return;
    if (res.ok) { run.reports[m] = res.report; addGames(run, res.report.solutions, m); }
    else if (!res.stopped) run.reports[m] = { error: res.error };
    delete run.progress[m];
    renderResults(owner);
  }));
  if (S.results[owner] !== run) return;
  if (guidedRun) await guidedRun;
  if (S.results[owner] !== run) return;
  if (masters) await masters;
  if (lichessGames) await lichessGames;
  if (S.results[owner] !== run) return;
  if (run.status === 'searching') finishRun(run, 'done');
}

async function runGuided(run) {
  const owner = run.owner;
  const engines = (await searchPlan({ hash: 16 })).k;
  const book = await loadBook();
  if (S.results[owner] !== run || run.status !== 'searching') return;
  const nodes = evalCache.nodes;
  const gs = new GuidedSearch({
    cache: evalCache, engines, book, profile: searchProfile,
    settings: { rankNodes: Math.round(nodes * 0.8), progressNodes: Math.round(nodes * 0.4) },
  });
  S.guides[owner] = gs;
  const real = (g) => g.kinds.has('yours') || g.kinds.has('master') || g.kinds.has('lichess');
  const guides = () => run.games.filter((g) => g.grade?.score != null && real(g))
    .sort((a, b) => b.grade.score - a.grade.score).slice(0, 4).map((g) => g.uci);
  const seeds = () => run.games.filter((g) => g.grade?.score != null && !real(g) && (g.kinds.has('realistic') || g.kinds.has('shortest')))
    .sort((a, b) => b.grade.score - a.grade.score).slice(0, 4).map((g) => g.uci);
  const hintA = fenKey(run.start) === fenKey(START) ? 0 : pliesFromFen(run.start);
  const hintB = pliesFromFen(run.target);
  const lengthHint = hintB != null && hintA != null && hintB > hintA ? hintB - hintA : null;
  run.guided = { phase: 'start', games: 0 };
  renderResults(owner);
  try {
    await gs.run({
      start: run.start, target: run.target, opts: run.opts, deadline: run.deadline - 500,
      minPlies: run.reach.lower_bound_plies, knownPlies: () => run.reports.shortest?.shortest_plies ?? null, lengthHint, seeds, guides,
      after: (fen, u) => JSON.parse(W.apply_uci(fen, u)).fen,
      onGame: (line, replaces, grade) => {
        if (S.results[owner] !== run) return;
        addGames(run, [{ uci: line, plies: line.length, plan_id: -1, score: 0, grade }], 'guided', replaces);
        throttledResults(owner);
      },
      onProgress: (p) => { if (S.results[owner] === run) { run.guided = p; throttledResults(owner); } },
    });
  } catch (err) {
    console.warn('guided search stopped:', err);
  }
  if (S.guides[owner] === gs) S.guides[owner] = null;
  for (const e of gs.engines) e.terminate();
  run.guided = null;
}

function samePosition(a, b) {
  const x = a.split(' '), y = b.split(' ');
  return x[0] === y[0] && x[1] === y[1] && x[2] === y[2] && (x[3] === y[3] || x[3] === '-' || y[3] === '-');
}

async function lookupMasters(run) {
  const owner = run.owner;
  run.masters = { status: 'looking' };
  throttledResults(owner);
  const r = await masterGames(run.target, { max: 8 });
  if (S.results[owner] !== run) return;
  if (r.error) { run.masters = { status: 'error', error: r.error }; throttledResults(owner); return; }
  run.masters = { status: 'done', total: r.total, added: 0 };
  for (const mg of r.games.slice(0, 5)) {
    const pgn = await masterPgn(mg.id);
    if (S.results[owner] !== run) return;
    if (!pgn) continue;
    const p = JSON.parse(W.parse_game(pgn));
    if (!p.ok || fenKey(p.start_fen) !== fenKey(START)) continue;
    const idx = p.moves.findIndex((m) => samePosition(m.fen, run.target));
    if (idx < 0) continue;
    const uci = p.moves.slice(0, idx + 1).map((m) => m.u);
    addGames(run, [{ uci, plies: uci.length, plan_id: -1, score: 0, meta: mg }], 'master');
    run.masters.added++;
    throttledResults(owner);
  }
  throttledResults(owner);
}

async function lookupLichessGames(run) {
  const owner = run.owner;
  run.lichess = { status: 'looking' };
  throttledResults(owner);
  try {
    const j = await lichessExplorer(run.target, { ratings: [2200, 2500], topGames: 8, moves: 0 });
    if (S.results[owner] !== run) return;
    run.lichess = { status: 'done', total: (j.white || 0) + (j.draws || 0) + (j.black || 0), added: 0 };
    for (const tg of (j.topGames || []).slice(0, 5)) {
      const pgn = await lichessGamePgn(tg.id);
      if (S.results[owner] !== run) return;
      if (!pgn) continue;
      const p = JSON.parse(W.parse_game(pgn));
      if (!p.ok || fenKey(p.start_fen) !== fenKey(START)) continue;
      const idx = p.moves.findIndex((m) => samePosition(m.fen, run.target));
      if (idx < 0) continue;
      const uci = p.moves.slice(0, idx + 1).map((m) => m.u);
      const meta = { white: tg.white?.name || '?', whiteElo: tg.white?.rating || null, black: tg.black?.name || '?', blackElo: tg.black?.rating || null, year: tg.year || null, site: 'lichess', url: `https://lichess.org/${tg.id}` };
      addGames(run, [{ uci, plies: uci.length, plan_id: -1, score: 0, meta }], 'lichess');
      run.lichess.added++;
      throttledResults(owner);
    }
  } catch (err) {
    if (S.results[owner] === run) run.lichess = { status: 'error', error: err.message };
  }
  throttledResults(owner);
}

function finishRun(run, status, error) {
  run.status = status;
  run.error = error || null;
  $(run.owner + 'Run').disabled = false;
  $(run.owner + 'Stop').hidden = true;
  renderResults(run.owner);
  gradeRun(run);
}

function addYourGame(run) {
  const L = S.loaded;
  if (!L || fenKey(L.start_fen) !== fenKey(START) || !L.pick) return;
  if (fenKey(L.moves[L.pick - 1].fen) !== fenKey(run.target)) return;
  const mv = L.moves.slice(0, L.pick);
  addGames(run, [{ uci: mv.map((m) => m.u), san: mv.map((m) => m.s), plies: mv.length, plan_id: -1, score: 0, meta: L.meta }], 'yours');
}

function addGames(run, sols, kind, replaces = null) {
  let added = false;
  for (const s of sols || []) {
    const id = s.uci.join(' ');
    let g = run.games.find((x) => x.id === id);
    if (!g) {
      const line = replay(run.start, s.uci);
      if (line.length !== s.uci.length) continue;
      g = { id, gid: ++run.nextGid, uci: s.uci, san: line.map((m) => m.s), fens: line.map((m) => m.fen), plies: s.uci.length, plan: s.plan_id, score: s.score, kinds: new Set(), grade: s.grade || null, meta: s.meta || null };
      run.games.push(g);
      added = true;
    }
    g.kinds.add(kind);
    if (s.meta && !g.meta) g.meta = s.meta;
  }
  if (replaces) {
    const old = run.games.find((x) => x.id === replaces.join(' '));
    const replaying = S.replay?.owner === run.owner && S.replay.gid === old?.gid;
    if (old && !replaying && old.kinds.size === 1 && old.kinds.has('guided')) run.games = run.games.filter((x) => x !== old);
  }
  if (added) gradeRun(run);
}

function gradeRun(run) {
  for (const g of run.games) {
    if (g.grade || g.grading) continue;
    g.grading = true;
    grader.grade([run.start, ...g.fens], (d, t) => { g.gradeStep = d / t; throttledResults(run.owner); }, run.owner)
      .then((res) => { g.grade = res; g.grading = false; throttledResults(run.owner); if (S.replay) updateEvalBar(); })
      .catch((err) => {
        g.grading = false;
        if (err?.message !== 'cancelled') { g.gradeErr = err?.message || 'Stockfish failed'; run.gradeErr = g.gradeErr; throttledResults(run.owner); }
      });
  }
}

let resultTimers = {};
function throttledResults(owner) {
  if (resultTimers[owner]) return;
  resultTimers[owner] = setTimeout(() => { resultTimers[owner] = null; renderResults(owner); }, 250);
}

function findGame(rep) {
  return S.results[rep.owner]?.games.find((g) => g.gid === rep.gid) || null;
}

const gradeOf = (g) => g.grade?.score ?? -1;
const errorsOf = (g) => (g.grade ? g.grade.blunders * 10 + g.grade.mistakes : 99);
function sortedGames(run) {
  const gs = run.games.slice();
  if (run.sort === 'length') gs.sort((a, b) => a.plies - b.plies || gradeOf(b) - gradeOf(a));
  else gs.sort((a, b) => gradeOf(b) - gradeOf(a) || errorsOf(a) - errorsOf(b) || a.plies - b.plies);
  return gs;
}

function plyText(n) {
  const moves = Math.ceil(n / 2);
  return `${n} ${n === 1 ? 'ply' : 'plies'} · ${moves} move${moves === 1 ? '' : 's'}`;
}

function renderResults(owner) {
  const out = $(owner + 'Out');
  const run = S.results[owner];
  if (!run) { out.innerHTML = ''; return; }
  let html = '';
  const isPath = owner === 'path';
  if (run.status === 'error') html += `<div class="verdict bad"><h3>Something went wrong</h3><p class="msg">${esc(run.error)}</p></div>`;
  if (run.reach) {
    const r = run.reach;
    if (!r.possible) {
      html += `<div class="verdict bad"><h3>${isPath ? 'B can\'t be reached from A' : 'This position can\'t arise in a real game'}</h3><ul>${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
    } else {
      const notes = r.notes?.length ? `<details><summary class="small">What the position tells us (${r.notes.length})</summary><ul class="small">${r.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : '';
      html += `<div class="verdict ok"><h3>${isPath ? 'B is reachable from A' : 'This position is reachable'}</h3><p class="msg muted">It takes at least ${plyText(r.lower_bound_plies)}.</p>${notes}</div>`;
    }
  } else if (run.status === 'checking') html += `<div class="progress"><span>Checking whether it's reachable…</span><div class="bar"><i></i></div></div>`;

  const prog = Object.entries(run.progress);
  if (run.status === 'searching') {
    const lines = prog.length
      ? prog.map(([m, p]) => `<span>${m === 'shortest' ? 'Shortest' : 'Realistic'}: ${esc(p.phase || 'searching')}${p.current_bound ? ` · trying ${p.current_bound} plies` : ''} · ${fmt(p.nodes)} positions · ${(p.elapsed_ms / 1000).toFixed(1)} s</span>`).join('')
      : '<span>Starting the search…</span>';
    const gd = run.guided;
    let gl = '';
    if (gd) {
      const doing = gd.phase === 'repair' ? `improving the best game (around move ${Math.ceil((gd.move || 1) / 2)})`
        : gd.phase === 'beam' ? `pass ${gd.pass} · ply ${gd.ply} of up to ${gd.maxPly}` : 'starting';
      const found = gd.games ? ` · ${gd.games} game${gd.games === 1 ? '' : 's'} so far, best ${Math.round(gd.best)}%` : '';
      gl = `<span>Stockfish-guided search: ${doing}${found}</span>`;
    }
    const left = Math.max(0, run.deadline - performance.now());
    html += `<div class="progress">${prog.length || !gd ? lines : ''}${gl}<span>${durationText(left)} left</span><div class="bar"><i></i></div></div>`;
  }
  if (run.status === 'stopped') html += `<p class="msg warn">Stopped. Showing what was found before you stopped it.</p>`;
  const M = run.masters;
  if (M?.status === 'looking') html += `<p class="msg muted small">Looking for master games that reached this position…</p>`;
  else if (M?.status === 'error') html += `<p class="msg muted small">Master games: skipped, because ${esc(M.error)}.</p>`;
  else if (M?.status === 'done') html += `<p class="msg muted small">${M.total ? `The lichess masters database has ${fmt(M.total)} game${M.total === 1 ? '' : 's'} that reached this position${M.added ? `; ${M.added} ${M.added === 1 ? 'is' : 'are'} listed below` : ''}.` : 'No master game in the lichess database reached this exact position.'}</p>`;
  const LG = run.lichess;
  if (LG?.status === 'looking') html += `<p class="msg muted small">Looking for lichess games rated 2200+ that reached this position…</p>`;
  else if (LG?.status === 'error') html += `<p class="msg muted small">lichess games: skipped, because ${esc(LG.error)}</p>`;
  else if (LG?.status === 'done') html += `<p class="msg muted small">${LG.total ? `lichess has ${fmt(LG.total)} rated game${LG.total === 1 ? '' : 's'} between players rated 2200+ that reached this position${LG.added ? `; ${LG.added} ${LG.added === 1 ? 'is' : 'are'} listed below` : ''}.` : 'No lichess game between players rated 2200+ reached this exact position.'}</p>`;

  const sr = run.reports.shortest;
  const rr = run.reports.realistic;
  if (sr && !sr.error) {
    html += `<div class="summary">`;
    if (sr.shortest_plies != null) html += `<div><div class="big">${sr.shortest_plies}</div><div class="cap">${sr.proven_shortest ? 'plies in the shortest possible game (proven)' : 'plies in the shortest game found (shorter ones may exist)'}</div></div>`;
    if (sr.shortest_game_count != null) html += `<div><div class="big">${fmt(sr.shortest_game_count)}</div><div class="cap">different games of that length${sr.plan_count != null ? `, in ${fmt(sr.plan_count)} different plan${sr.plan_count === 1 ? '' : 's'} (move orders aside)` : ''}</div></div>`;
    html += `</div>`;
    if (sr.message && sr.shortest_game_count == null) html += `<p class="msg muted">${esc(sr.message)}</p>`;
  }
  for (const [m, rep] of [['Shortest', sr], ['Realistic', rr]]) if (rep?.error) html += `<p class="msg bad">${m} search: ${esc(rep.error)}</p>`;
  if (rr && !rr.error && rr.message && !rr.solutions?.length) html += `<p class="msg muted">Realistic: ${esc(rr.message)}</p>`;
  if (['done', 'stopped'].includes(run.status) && !run.games.length && run.reach?.possible) {
    html += `<p class="msg warn">No ${isPath ? 'path' : 'game'} found in the time allowed. Try a longer search time${isPath ? ' or the looser match for B' : ''}.</p>`;
  }

  if (run.games.length) {
    const pending = run.games.filter((g) => !g.grade).length;
    html += `<div class="sortbar"><span>Sort by</span><div class="seg" data-sort-owner="${owner}"><button data-sort="grade" aria-pressed="${run.sort === 'grade'}">Best graded</button><button data-sort="length" aria-pressed="${run.sort === 'length'}">Shortest</button></div></div>`;
    if (run.gradeErr) html += `<p class="msg warn small">Couldn't grade: ${esc(run.gradeErr)}</p>`;
    else if (pending) html += `<p class="msg muted small">Grading with Stockfish: ${run.games.length - pending} of ${run.games.length} done.</p>`;
    html += `<ol class="games">`;
    const shown = sortedGames(run);
    const SHOW = 40;
    for (const g of shown.slice(0, SHOW)) {
      const active = S.replay?.owner === owner && S.replay.gid === g.gid;
      const tags = [];
      if (g.kinds.has('yours')) tags.push('<span class="tag yours">Your game</span>');
      if (g.kinds.has('master')) tags.push('<span class="tag master">Master game</span>');
      if (g.kinds.has('lichess')) tags.push('<span class="tag master">lichess game</span>');
      if (g.kinds.has('shortest')) tags.push('<span class="tag short">Shortest</span>');
      if (g.kinds.has('realistic')) tags.push('<span class="tag real">Realistic</span>');
      if (g.kinds.has('guided')) tags.push('<span class="tag guided">Engine-guided</span>');
      if (sr?.plan_count > 1 && g.plan >= 0 && g.kinds.has('shortest')) tags.push(`<span class="tag">Plan ${g.plan + 1}</span>`);
      let grade = `<span class="grade muted"><small>${g.gradeErr ? 'not graded' : g.grading ? `grading ${Math.round((g.gradeStep || 0) * 100)}%` : 'waiting to grade'}</small></span>`;
      if (g.grade?.score != null) {
        const G = g.grade;
        const side = (c, name) => {
          const P = G.sides[c];
          if (P.accuracy == null) return '';
          const bad = [P.blunders && `${P.blunders} blunder${P.blunders > 1 ? 's' : ''}`, P.mistakes && `${P.mistakes} mistake${P.mistakes > 1 ? 's' : ''}`].filter(Boolean);
          return `${name} ${Math.round(P.accuracy)}%${bad.length ? ` (${bad.join(', ')})` : ''}`;
        };
        const sides = [side('w', 'White'), side('b', 'Black')].filter(Boolean).join(' · ');
        grade = `<span class="grade" title="Accuracy as lichess computes it, from Stockfish: the average of both sides">${Math.round(G.score)}%<small>${sides}</small></span>`;
      }
      const acc = g.meta?.accuracy;
      const site = acc && acc.white != null && acc.black != null ? ` · ${esc(g.meta.site)}'s accuracy ${esc(acc.white.toFixed(1))} / ${esc(acc.black.toFixed(1))}` : '';
      const who = g.meta ? `<p class="g-who">${esc(g.meta.white)}${g.meta.whiteElo ? ` (${esc(g.meta.whiteElo)})` : ''} – ${esc(g.meta.black)}${g.meta.blackElo ? ` (${esc(g.meta.blackElo)})` : ''}${g.meta.year ? `, ${esc(g.meta.year)}` : ''}${site}</p>` : '';
      html += `<li class="game${active ? ' active' : ''}" data-gid="${g.gid}">
        <div class="g-head">${tags.join('')}<span class="g-len">${plyText(g.plies)}</span>${grade}</div>${who}
        <p class="g-moves">${sanHtml(run.start, g.san, isPath ? run.side : null)}</p>
        <div class="row"><button data-act="replay">${active ? 'Replaying' : 'Replay'}</button><button data-act="moves">Copy moves</button><button data-act="pgn">Copy PGN</button><button data-act="play">Play it out</button></div>
      </li>`;
    }
    html += `</ol>`;
    if (shown.length > SHOW) html += `<p class="msg muted small">${fmt(shown.length - SHOW)} more game${shown.length - SHOW === 1 ? '' : 's'} not shown.</p>`;
  }
  out.innerHTML = html;
}

function onResultsClick(owner, e) {
  const sortBtn = e.target.closest('[data-sort]');
  const run = S.results[owner];
  if (sortBtn && run) { run.sort = sortBtn.dataset.sort; renderResults(owner); return; }
  const act = e.target.closest('[data-act]');
  if (!act || !run) return;
  const gid = +act.closest('.game').dataset.gid;
  const g = run.games.find((x) => x.gid === gid);
  if (!g) return;
  if (act.dataset.act === 'replay') {
    S.replay = { owner, gid, ply: g.plies };
    render();
    renderResults(owner);
  } else if (act.dataset.act === 'moves') {
    copyMoves(run.start, g.san);
  } else if (act.dataset.act === 'pgn') {
    copyText(W.to_pgn(run.start, JSON.stringify(g.uci), owner === 'path' ? 'Retrograde A to B' : 'Retrograde proof game'), 'PGN');
  } else if (act.dataset.act === 'play') {
    S.replay = null;
    const moves = g.uci.map((u, i) => ({ u, s: g.san[i], fen: g.fens[i] }));
    playFrom(run.start, moves, { both: true });
  }
}

function renderReplay(rep) {
  const run = S.results[rep.owner];
  const g = findGame(rep);
  if (!run || !g) { S.replay = null; render(); return; }
  rep.ply = Math.max(0, Math.min(g.plies, rep.ply));
  const fen = rep.ply === 0 ? run.start : g.fens[rep.ply - 1];
  const u = rep.ply > 0 ? g.uci[rep.ply - 1] : null;
  board.mode = 'view';
  board.setLegal(null);
  board.setMarks({});
  board.setFen(fen, { lastMove: u ? [u.slice(0, 2), u.slice(2, 4)] : null, check: info(fen).check });
  $('navs').hidden = false;
  const tag = g.grade?.per?.[rep.ply - 1]?.tag;
  const moveTxt = rep.ply === 0 ? 'start' : `after ${sanAt(run.start, g.san, rep.ply - 1)}`;
  $('status').innerHTML = `Game ${g.gid} · ${esc(moveTxt)}${tag ? ` · <span class="msg warn">${tag}</span>` : ''} · <button class="btn" id="closeReplay" style="min-height:34px;padding:4px 10px">Close</button>`;
  $('closeReplay').onclick = () => { S.replay = null; render(); renderResults(rep.owner); };
}

function sanAt(startFen, sans, i) {
  const parts = startFen.split(' ');
  const ply = i + (parts[1] === 'b' ? 1 : 0);
  const num = +(parts[5] || 1) + Math.floor(ply / 2);
  return `${num}${ply % 2 ? '…' : '.'} ${sans[i]}`;
}

function renderTraceTarget() {
  const inf = info(S.setupFen);
  $('traceTarget').innerHTML = `<span class="trace-mini">${miniBoard(S.setupFen, { orientation: S.orientation, size: 120 })}</span>
    <div style="display:grid;gap:6px"><strong>Target: the position from Set up</strong>
    <span class="muted small">${inf.ok ? turnName(inf.turn) + ' to move' : esc(inf.error)}</span>
    <button class="btn" data-goto-setup style="justify-self:start">Change it</button></div>`;
}

function renderSlots() {
  for (const k of ['A', 'B']) {
    const fen = S[k];
    const wrap = $('slot' + k).querySelector('.mini-wrap');
    wrap.innerHTML = fen ? miniBoard(fen, { orientation: S.orientation, size: 200 }) + `<p class="msg muted small">${turnName(fen.split(' ')[1])} to move</p>` : '<p class="msg muted small">Not set yet. Set up a position, then press Use set-up position.</p>';
    $('slot' + k).querySelector('[data-show]').disabled = !fen;
  }
}

function nav(where) {
  if (S.tab === 'review' && review.nav(where)) return;
  if (where === 'prevkey' || where === 'nextkey') return;
  if (S.tab === 'play' && S.coachOn && coach?.C.peek && coach.peekNav(where)) return;
  if (S.tab === 'puzzles' && trainer.nav(where)) return;
  if (S.tab === 'lessons' && lessons.nav(where)) return;
  if (S.tab === 'games' && library.nav(where)) return;
  if (S.replay && S.replay.owner === S.tab) {
    const g = findGame(S.replay);
    if (!g) return;
    S.replay.ply = { first: 0, prev: S.replay.ply - 1, next: S.replay.ply + 1, last: g.plies }[where];
    render();
    return;
  }
  if (S.tab === 'play' && S.game) {
    const n = S.game.moves.length;
    S.game.ply = Math.max(0, Math.min(n, { first: 0, prev: S.game.ply - 1, next: S.game.ply + 1, last: n }[where]));
    S.playGen++;
    bot.stop();
    S.thinking = false;
    S.coach = null;
    renderCoach();
    render();
    resumeBot();
    analyze();
    updateThreat();
    return;
  }
  if (S.tab === 'setup' && S.setupSub === 'moves' && S.loaded) {
    const n = S.loaded.moves.length;
    pickLoaded({ first: 0, prev: S.loaded.pick - 1, next: S.loaded.pick + 1, last: n }[where]);
  }
}

function snapshotState() {
  return {
    tab: S.tab, setupSub: S.setupSub, src: S.src, setupFen: S.setupFen,
    orientation: modeOf(S.opp) === 'computer' ? S.orientation : S.cpu?.orientation || 'white',
    game: cpuGame() ? { start: cpuGame().start, moves: cpuGame().moves, ply: cpuGame().ply } : null,
    opp: modeOf(S.opp) === 'computer' ? S.opp : S.cpuOpp || 'engine', userColor: S.userColor, level: S.level, levels: 2, think: S.think, evalOn: S.evalOn, arrowOn: S.arrowOn, linesOn: S.linesOn,
    threatOn: S.threatOn, coachOn: S.coachOn, maiaElo: S.maiaElo, passClock: S.passClock, passFlip: S.passFlip,
    A: S.A, B: S.B, side: S.side, match: S.match, ignoreStm: S.ignoreStm, traceMode: S.traceMode, pathMode: S.pathMode,
    movesText: keptMovesText(), loadedMeta: S.loaded?.meta || null, gameAt: S.gameAt || 0, loadedAt: S.loadedAt || 0,
  };
}

function cpuGame() {
  return modeOf(S.opp) === 'computer' ? S.game : S.cpu?.game || null;
}

function keptMovesText() {
  const text = $('movesText').value;
  if (text.length <= 200000) return text;
  if (!S.loaded?.moves?.length) return '';
  try { return W.to_pgn(S.loaded.start_fen, JSON.stringify(S.loaded.moves.map((m) => m.u)), 'Loaded game'); } catch { return ''; }
}
let snapTimer = null;
function snapshot() {
  if (snapTimer) return;
  snapTimer = setTimeout(() => {
    snapTimer = null;
    const st = snapshotState();
    store.set('session', st);
  }, 400);
}

const myNames = () => store.get('myNames', []);
function rememberName(name) {
  const n = String(name || '').trim();
  if (!n) return;
  store.set('myNames', [n, ...myNames().filter((x) => x.toLowerCase() !== n.toLowerCase())].slice(0, 4));
}

function playFrom(start, moves, { both = false } = {}) {
  setTab('play');
  if (S.duel) return;
  const fen = moves.length ? moves[moves.length - 1].fen : start;
  if (both) { S.opp = 'none'; S.cpuOpp = 'none'; setSeg('oppSeg', 'opp', 'none'); $('engineOpts').hidden = true; }
  else if (vsBot()) { S.userColor = info(fen).turn === 'b' ? 'b' : 'w'; setSeg('colorSeg', 'color', S.userColor); }
  syncOpponent();
  newGame(start, moves);
  if (!vsBot()) S.orientation = info(fen).turn === 'b' ? 'black' : 'white';
  render();
}

function trainingContext(tab) {
  return {
    $, $$, esc, board, info, destsOf, replay, store, toast, setSeg, setTab, render,
    apply: (fen, u) => JSON.parse(W.apply_uci(fen, u)),
    parseMoves: (text) => { const r = JSON.parse(W.parse_game(text)); return r.ok && !r.error ? r : null; },
    parseGame: (text) => JSON.parse(W.parse_game(text)),
    looksLikeLink: (text) => looksLikeGameLink(text),
    importLink: (text) => { setTab('setup'); setSetupSub('moves'); $('importBox').value = text.trim(); runImport(text.trim()); },
    copyMoves,
    status: (t) => { $('status').textContent = t; },
    showNavs: () => { $('navs').hidden = false; },
    showBoard: showStage,
    setOrientation: (o) => { S.orient[tab] = o; },
    startFen: START, setupFen: () => S.setupFen,
    loadedGame: () => S.loaded, playGame: () => (locked() ? null : S.game), loadedAt: () => S.loadedAt || 0, playAt: () => S.gameAt || 0,
    engineSettings, autoEngines: autoSearchEngines, searchPlan, keepAwake, loadBook,
    myNames, rememberName,
    playFrom: (start, moves) => playFrom(start, moves, { both: S.tab === 'puzzles' }),
    addMistakes: (cards) => addMistakeCards(cards),
    gotoMistakes: () => { setTab('puzzles'); trainer.showMistakes(); },
    startDrill: (o) => trainer.startDrill(o),
    practiseTheme: (t) => { setTab('puzzles'); trainer.practiseTheme(t); },
    lessonProgress,
    gotoSetupMoves: () => { setTab('setup'); setSetupSub('moves'); },
    reviewLoaded: () => { setTab('review'); review.reviewNow('loaded'); },
    savedGames: (name) => (library ? library.gamesOf(name) : Promise.resolve([])),
    openGame: (raw, where, opts) => openSavedGame(raw, where, opts),
    openMany: (acct) => { many?.choose(acct); setTab('many'); },
    openLesson: (name, arg) => { setTab('lessons'); if (name && name !== 'list') lessons.openSub(name, arg); },
    miniBoard: (fen, o) => miniBoard(fen, { orientation: 'white', ...o }),
    solveRetro,
  };
}

function solveRetro(req) {
  return new Promise((resolve) => {
    const w = solverWorker();
    const timer = setTimeout(() => { w.terminate(); resolve({ ok: false, error: 'timeout' }); }, (req.time_limit_ms || 5000) + 15000);
    w.onmessage = (e) => { if (e.data.type === 'done') { clearTimeout(timer); w.terminate(); resolve(e.data.result); } };
    w.onerror = (e) => { clearTimeout(timer); w.terminate(); resolve({ ok: false, error: e.message || 'The solver crashed.' }); };
    w.postMessage({ id: 1, type: 'solve', req });
  });
}

function renderLichessNote() {
  const el = $('lichessNote');
  if (!el) return;
  const s = lichessSession();
  el.innerHTML = s
    ? `Signed in to lichess${s.user ? ` as <b>${esc(s.user)}</b>` : ''}: rated lichess games between players rated 2200+ that reached the position are searched too. <button class="linkish" data-lichess="out">Sign out</button>`
    : `<button class="linkish" data-lichess="in">Sign in with lichess</button> to also search lichess's rated games between strong players (2200+), not just master games.`;
}

function bindUi() {
  bindMenus();
  $('setupSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-sub]'); if (b) setSetupSub(b.dataset.sub); });
  $('srcPhoto').addEventListener('change', (e) => {
    S.src = e.target.checked ? 'photo' : 'screenshot';
    if (S.shot) { if (S.src === 'photo') defaultQuad('Drag the four handles onto the corners of the playing area (not the frame), then press Read position.'); else findBoard(); }
    snapshot();
  });
  $('drop').addEventListener('click', (e) => { if (e.target.tagName !== 'INPUT') $('file').click(); });
  $('file').addEventListener('change', (e) => { loadImageFile(e.target.files[0]); e.target.value = ''; });
  for (const ev of ['dragenter', 'dragover']) $('drop').addEventListener(ev, (e) => { e.preventDefault(); $('drop').classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) $('drop').addEventListener(ev, () => $('drop').classList.remove('over'));
  $('drop').addEventListener('drop', (e) => { e.preventDefault(); loadImageFile(e.dataTransfer.files[0]); });
  window.addEventListener('dragover', (e) => { if (S.tab === 'setup') e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (S.tab === 'setup' && !e.defaultPrevented && e.dataTransfer?.files?.[0]) { e.preventDefault(); loadImageFile(e.dataTransfer.files[0]); } });
  document.addEventListener('paste', (e) => {
    if (S.tab !== 'setup') return;
    const items = [...(e.clipboardData?.items || [])];
    const img = items.find((i) => i.type.startsWith('image/'));
    if (img) { e.preventDefault(); if (S.setupSub !== 'shot') setSetupSub('shot'); loadImageFile(img.getAsFile()); return; }
    const tag = document.activeElement?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    const text = e.clipboardData?.getData('text');
    if (text && looksLikeGameLink(text)) { e.preventDefault(); setSetupSub('moves'); $('importBox').value = text.trim(); runImport(text.trim()); return; }
    if (text && text.trim()) { e.preventDefault(); setSetupSub('moves'); $('movesText').value = text; loadMoves(); }
  });
  $('findBoard').addEventListener('click', findBoard);
  $('readBoard').addEventListener('click', readBoard);
  $('clearShot').addEventListener('click', () => { S.shot = null; $('shot').hidden = true; $('drop').hidden = false; $('quadSvg').innerHTML = ''; });
  bindQuadDrag();
  $('rotateRead').addEventListener('click', rotateReading);
  $('learnRead').addEventListener('click', learnReading);

  $('loadMoves').addEventListener('click', loadMoves);
  $('importGo').addEventListener('click', () => runImport($('importBox').value));
  $('importBox').addEventListener('keydown', (e) => { if (e.key === 'Enter') runImport($('importBox').value); });
  $('importBox').addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text');
    if (text && looksLikeGameLink(text)) { e.preventDefault(); $('importBox').value = text.trim(); runImport(text.trim()); }
  });
  const findWith = () => { const u = $('importUser').value.trim(); if (u) runImport(S.importPending || $('importBox').value, u); };
  $('importUserGo').addEventListener('click', findWith);
  $('importUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') findWith(); });
  $('importList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-game]');
    if (b && S.importList) loadImported(S.importList[+b.dataset.game]);
  });
  $('movesText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) loadMoves(); });
  $('movesSlider').addEventListener('input', (e) => pickLoaded(+e.target.value));
  $('movesList').addEventListener('click', (e) => { const b = e.target.closest('[data-ply]'); if (b) pickLoaded(+b.dataset.ply); });

  $('stmSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-stm]');
    if (!b) return;
    S.edit.stm = b.dataset.stm;
    onEdit(placementToMap(S.setupFen));
  });
  for (const k of ['K', 'Q', 'k', 'q']) $('c' + k).addEventListener('change', (e) => { S.edit.castle[k] = e.target.checked; onEdit(placementToMap(S.setupFen)); });
  $('epSel').addEventListener('change', (e) => { S.edit.ep = e.target.value; onEdit(placementToMap(S.setupFen)); });
  $('startPos').addEventListener('click', () => { setSetupFen(START); render(); });
  $('clearBoard').addEventListener('click', () => { setSetupFen('8/8/8/8/8/8/8/8 w - - 0 1'); render(); });
  $('fenInput').addEventListener('change', (e) => {
    const inf = info(e.target.value);
    if (!inf.ok) { $('setupMsg').className = 'msg bad'; $('setupMsg').textContent = inf.error; return; }
    setSetupFen(inf.fen);
    render();
  });
  for (const b of $$('[data-goto]')) b.addEventListener('click', () => {
    if (!validateSetup()) return;
    const t = b.dataset.goto;
    if (t === 'play') {
      if (vsBot()) { S.userColor = info(S.setupFen).turn === 'b' ? 'b' : 'w'; setSeg('colorSeg', 'color', S.userColor); syncPlaySummary(); }
      setTab('play');
      newGameFromSetup();
    }
    else if (t === 'review') { setTab('review'); review.reviewNow('loaded'); }
    else if (t === 'path') {
      if (!S.A) S.A = info(S.setupFen).fen; else S.B = info(S.setupFen).fen;
      S.pathShow = S.B ? 'B' : 'A';
      setTab('path');
      toast(S.B ? 'Set as B' : 'Set as A. Now set up B and press Use in A → B again.');
    } else setTab(t);
  });
  document.addEventListener('click', (e) => { if (e.target.closest('[data-goto-setup]')) setTab('setup'); });
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-goto-tab]'); if (b) setTab(b.dataset.gotoTab); });

  $('oppSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-opp]');
    if (!b) return;
    if (modeOf(S.opp) !== 'computer') return;
    S.opp = b.dataset.opp;
    S.cpuOpp = S.opp;
    setSeg('oppSeg', 'opp', S.opp);
    $('engineOpts').hidden = !vsBot();
    syncOpponent();
    S.playGen++; bot.stop(); S.thinking = false;
    render(); afterMove();
  });
  $('passClock').innerHTML = TIME_CONTROLS.map((t) => `<option value="${t.id}">${t.label}</option>`).join('');
  $('passClock').value = TIME_CONTROLS.some((t) => t.id === S.passClock) ? S.passClock : '300+0';
  $('passFlip').checked = S.passFlip;
  $('passClock').addEventListener('change', (e) => { S.passClock = e.target.value; syncPlaySummary(); snapshot(); });
  $('passFlip').addEventListener('change', (e) => { S.passFlip = e.target.checked; snapshot(); });
  $('passStart').addEventListener('click', () => {
    if (locked() || S.opp !== 'pass') return;
    match.start({ kind: 'pass', tc: parseTc(S.passClock), flip: S.passFlip, start: START });
  });
  $('colorSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    S.userColor = b.dataset.color;
    setSeg('colorSeg', 'color', S.userColor);
    syncPlaySummary();
    S.orientation = S.userColor === 'w' ? 'white' : 'black';
    S.playGen++; bot.stop(); S.thinking = false;
    render(); afterMove();
  });
  $('level').addEventListener('input', (e) => { S.level = +e.target.value; syncLevel(); snapshot(); });
  $('maiaElo').addEventListener('change', (e) => { S.maiaElo = +e.target.value; syncPlaySummary(); snapshot(); });
  $('thinkTime').addEventListener('change', (e) => { S.think = +e.target.value; syncLevel(); snapshot(); });
  bindEngineDialog();
  for (const [id, key] of [['evalOn', 'evalOn'], ['arrowOn', 'arrowOn'], ['linesOn', 'linesOn']]) {
    $(id).addEventListener('change', (e) => { S[key] = e.target.checked; if (S.analysis) S.analysis.running = false; analyst.stop(); render(); analyze(); });
  }
  $('threatOn').addEventListener('change', (e) => { S.threatOn = e.target.checked; S.threat = null; updateThreat(); render(); snapshot(); });
  $('coachOn').addEventListener('change', (e) => { S.coachOn = e.target.checked; S.coach = null; coach.C.peek = null; renderCoach(); render(); snapshot(); coachAfterMove(); });
  $('coachBox').addEventListener('toggle', (e) => { if (e.target.matches?.('.co-more')) coach.C.moreOpen = e.target.open; }, true);
  $('coachBox').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cl]');
    if (chip) {
      const [id, k] = chip.dataset.cl.split(':').map(Number);
      const nar = coach.lineById(id);
      if (nar) coach.peekStart(nar, k);
      return;
    }
    const b = e.target.closest('[data-coach]');
    if (b && ['pprev', 'pnext', 'unpeek', 'reveal', 'nudge'].includes(b.dataset.coach)) {
      const a = b.dataset.coach;
      if (a === 'unpeek') { coach.C.peek = null; renderCoach(); render(); }
      else if (a === 'nudge') { const f = gameFen(); coach.C.nudge = coach.C.nudge === f ? null : f; renderCoach(); render(); }
      else if (a === 'reveal') { const f = gameFen(); coach.C.reveal = coach.C.reveal === f ? null : f; renderCoach(); render(); }
      else coach.peekNav(a === 'pprev' ? 'prev' : 'next');
      return;
    }
    const c = S.coach;
    if (!b || !c) return;
    S.coach = null;
    if (b.dataset.coach === 'play' && S.game && gameFen() === c.fen) { coach.C.verdict = c.v || null; commitUserMove(c.u); }
    else if (b.dataset.coach !== 'play') toast(`Took back ${c.san}`);
    renderCoach();
    render();
    resumeBot();
  });
  $('newGame').addEventListener('click', () => {
    const prev = S.game?.moves.length ? { start: S.game.start, moves: S.game.moves.slice(), ply: S.game.ply } : null;
    const h = setupHistory();
    const ok = h ? newGame(h.start, h.moves) : newGame();
    if (ok && prev) toast('New game started.', { action: 'Undo', onAction: () => { newGame(prev.start, prev.moves, prev.ply); toast('Game restored.'); } });
  });
  $('takeback').addEventListener('click', takeback);
  $('hint').addEventListener('click', hint);
  $('playMoves').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ply]');
    if (!b || !S.game) return;
    S.game.ply = Math.max(0, Math.min(S.game.moves.length, +b.dataset.ply));
    S.playGen++; bot.stop(); S.thinking = false;
    S.coach = null;
    renderCoach();
    render(); resumeBot(); analyze(); updateThreat();
  });
  $('copyMoves').addEventListener('click', () => copyMoves(S.game?.start, S.game?.moves.map((m) => m.s)));
  $('copyLoadedMoves').addEventListener('click', () => copyMoves(S.loaded?.start_fen, S.loaded?.moves.map((m) => m.s)));
  $('copyPgn').addEventListener('click', () => S.game && copyText(W.to_pgn(S.game.start, JSON.stringify(S.game.moves.map((m) => m.u)), 'Retrograde game'), 'PGN'));
  $('copyFen').addEventListener('click', () => S.game && copyText(gameFen(), 'FEN'));
  $('reviewPlay').addEventListener('click', () => {
    if (!S.game?.moves.length) { toast('Play some moves first.'); return; }
    setTab('review');
    review.reviewNow('play');
  });

  $('traceMode').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) { S.traceMode = b.dataset.mode; setSeg('traceMode', 'mode', S.traceMode); } });
  $('pathMode').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) { S.pathMode = b.dataset.mode; setSeg('pathMode', 'mode', S.pathMode); } });
  $('traceRun').addEventListener('click', () => runSearch('trace'));
  $('pathRun').addEventListener('click', () => runSearch('path'));
  for (const [id, note] of [['traceTime', 'traceTimeNote'], ['pathTime', 'pathTimeNote']]) {
    const box = $(id), noteEl = $(note), plain = noteEl.textContent;
    const check = () => {
      const ms = parseSearchTime(box.value);
      const bad = box.value.trim() !== '' && ms == null;
      box.toggleAttribute('aria-invalid', bad);
      if (bad) box.setAttribute('aria-invalid', 'true');
      noteEl.textContent = bad ? 'That isn\'t a time between 5 seconds and 12 hours. Try 45, 45s, 2 min, 1h 30m or 2:30.'
        : ms != null ? `Searches for ${durationText(ms)}. ${plain.replace(/^A number alone means seconds; 2:30 means minutes and seconds\. /, '')}` : plain;
      noteEl.classList.toggle('bad', bad);
    };
    box.addEventListener('input', check);
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(id === 'traceTime' ? 'trace' : 'path'); });
    check();
  }
  $('traceStop').addEventListener('click', () => { stopSearch('trace'); finishRun(S.results.trace, 'stopped'); });
  $('pathStop').addEventListener('click', () => { stopSearch('path'); finishRun(S.results.path, 'stopped'); });
  $('traceOut').addEventListener('click', (e) => onResultsClick('trace', e));
  $('pathOut').addEventListener('click', (e) => onResultsClick('path', e));
  for (const b of $$('[data-set]')) b.addEventListener('click', () => {
    if (!validateSetup()) { toast('Fix the set-up position first.'); return; }
    S[b.dataset.set] = info(S.setupFen).fen;
    S.pathShow = b.dataset.set;
    renderSlots(); render();
  });
  for (const b of $$('[data-show]')) b.addEventListener('click', () => { S.pathShow = b.dataset.show; S.replay = null; render(); });
  $('swapAB').addEventListener('click', () => { [S.A, S.B] = [S.B, S.A]; renderSlots(); render(); });
  $('matchSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-match]'); if (b) { S.match = b.dataset.match; setSeg('matchSeg', 'match', S.match); } });
  $('ignoreStm').addEventListener('change', (e) => { S.ignoreStm = e.target.checked; });
  $('sideSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-side]'); if (b) { S.side = b.dataset.side; setSeg('sideSeg', 'side', S.side); if (S.results.path) { S.results.path.side = S.side; renderResults('path'); } } });

  $('flip').addEventListener('click', () => {
    const o = orientationFor(S.tab) === 'white' ? 'black' : 'white';
    if (OWN_ORIENT.has(S.tab)) S.orient[S.tab] = o; else S.orientation = o;
    render();
    if (S.tab === 'trace') renderTraceTarget();
    if (S.tab === 'path') renderSlots();
  });
  $('navFirst').addEventListener('click', () => nav('first'));
  $('navPrev').addEventListener('click', () => nav('prev'));
  $('navNext').addEventListener('click', () => nav('next'));
  $('navLast').addEventListener('click', () => nav('last'));
  $('navPrevKey').addEventListener('click', () => nav('prevkey'));
  $('navNextKey').addEventListener('click', () => nav('nextkey'));
  $('stageClose').addEventListener('click', closeStage);
  document.addEventListener('click', (e) => { if (e.target === document.body && document.body.classList.contains('stage-open')) closeStage(); });
  phoneLayout.addEventListener('change', () => { if (!phoneLayout.matches) closeStage(); });
  watchNav();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('stage-open') && !document.querySelector('dialog[open]')) { closeStage(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const el = document.activeElement;
    const typing = !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'
      || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file'].includes(el.type)));
    if (typing || document.querySelector('dialog[open]')) return;
    const stepping = !$('navs').hidden;
    if (e.key === 'ArrowLeft' && stepping) { nav(e.shiftKey ? 'prevkey' : 'prev'); e.preventDefault(); }
    else if (e.key === 'ArrowRight' && stepping) { nav(e.shiftKey ? 'nextkey' : 'next'); e.preventDefault(); }
    else if (e.key === 'Home' && stepping) { nav('first'); e.preventDefault(); }
    else if (e.key === 'End' && stepping) { nav('last'); e.preventDefault(); }
    else if ((e.key === 'f' || e.key === 'F') && !e.shiftKey) $('flip').click();
  });
  window.addEventListener('hashchange', () => setTab(location.hash.slice(1), { push: false }));
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lichess]');
    if (!b) return;
    if (b.dataset.lichess === 'in') signInWithLichess().catch((err) => toast(err.message));
    else signOutOfLichess().then(() => toast('Signed out of lichess'));
  });
  onLichessSession(() => { renderLichessNote(); if (S.tab === 'progress') progress.onShow(); });
}

function restore(st) {
  if (!st) return;
  try {
    Object.assign(S, {
      setupSub: st.setupSub || 'shot', src: st.src || 'screenshot', orientation: st.orientation || 'white',
      opp: ['engine', 'maia', 'none'].includes(st.opp) ? st.opp : 'engine', userColor: st.userColor || 'w',
      level: st.levels === 2 ? Math.max(0, Math.min(LEVELS.length - 1, st.level ?? 3)) : [0, 1, 2, 3, 4, 6, 8, 12][st.level ?? 3] ?? 3,
      think: THINK_TIMES.includes(st.think) ? st.think : 0,
      evalOn: st.evalOn ?? true, arrowOn: !!st.arrowOn, linesOn: !!st.linesOn, threatOn: !!st.threatOn, coachOn: !!st.coachOn,
      maiaElo: MAIA_LEVELS.includes(st.maiaElo) ? st.maiaElo : 1500,
      A: st.A || null, B: st.B || null, side: st.side || 'w', match: st.match || 'exact', ignoreStm: !!st.ignoreStm,
      traceMode: st.traceMode || 'both', pathMode: st.pathMode || 'both',
      passClock: typeof st.passClock === 'string' ? st.passClock : '300+0', passFlip: st.passFlip ?? true,
    });
    S.cpuOpp = S.opp;
    if (st.setupFen && info(st.setupFen).ok) setSetupFen(st.setupFen);
    if (st.game && info(st.game.start).ok) S.game = st.game;
    if (st.movesText) { $('movesText').value = st.movesText; restoreLoaded(st.movesText, st.loadedMeta); }
    S.gameAt = st.gameAt || 0;
    S.loadedAt = st.loadedAt || 0;
  } catch {}
}

function syncControls() {
  $('srcPhoto').checked = S.src === 'photo';
  setSeg('oppSeg', 'opp', S.opp);
  setSeg('colorSeg', 'color', S.userColor);
  $('engineOpts').hidden = !vsBot();
  syncOpponent();
  $('level').value = S.level;
  $('thinkTime').value = String(S.think);
  syncLevel();
  $('evalOn').checked = S.evalOn; $('arrowOn').checked = S.arrowOn; $('linesOn').checked = S.linesOn;
  $('threatOn').checked = S.threatOn; $('coachOn').checked = S.coachOn;
  setSeg('traceMode', 'mode', S.traceMode); setSeg('pathMode', 'mode', S.pathMode);
  setSeg('sideSeg', 'side', S.side); setSeg('matchSeg', 'match', S.match);
  $('ignoreStm').checked = S.ignoreStm;
  initLooks({ legacyBoard: store.get('boardTheme', null) });
}

async function start() {
  try {
    await init();
  } catch (err) {
    $('board').innerHTML = `<div class="loading">Couldn't load the WebAssembly module: ${esc(err.message)}</div>`;
    return;
  }
  FEAT = JSON.parse(W.features());
  FEAT.guide = FEAT.retro && typeof W.retro_children === 'function' && typeof W.retro_bounds === 'function';
  board = new Board($('board'));
  match = makeMatch({
    S, $, info, gameFen, lastFen, gameOverText: gameOver, newGame, render, afterMove, toast,
    onEnd: () => board.setLooks(null),
    onDone: () => { if (S.opp === 'pass') { newGame(START); S.orientation = 'white'; } },
    undo: (n) => { S.game.moves.length = Math.max(0, S.game.moves.length - n); S.game.ply = S.game.moves.length; S.gameAt = Date.now(); },
    onLock: (on) => { if (on) { analyst.stop(); S.hint = null; S.coach = null; coach?.reset(); } },
    onOver: () => { $('playMsg').className = 'msg'; $('playMsg').textContent = ''; online?.onOver(); },
  });
  online = makeOnline({
    W, S, $, match, board, myLook, lookPrefs, cleanLook, toast, render,
    replayMoves: (start, ucis) => replay(start, ucis).map((m) => ({ u: m.u, s: m.s, fen: m.fen })),
    applyRemote: applyRemoteMove,
    turn: () => info(lastFen()).turn,
    showPlay: () => { if (S.page !== 'online') setTab('online'); },
    resetBoard: () => { newGame(START); S.orientation = 'white'; },
  });
  S.onMoved = (u, mover) => { if (S.duel?.kind === 'online') online.localMove(u, mover); };
  loadOpeningNames().then((names) => { S.openingNames = names; if (S.tab === 'play') renderPlay(); });
  board.onEdit = onEdit;
  board.onSquareTap = (sq) => {
    const list = S.reading?.alts?.[sq];
    if (!list || list.length < 2) return;
    const map = placementToMap(S.setupFen);
    const cur = map.get(sq) ?? null;
    const i = list.indexOf(cur);
    const next = list[(i + 1) % list.length];
    if (next) map.set(sq, next); else map.delete(sq);
    const keep = S.reading.marks[sq];
    board.setMap(map, { animate: false });
    onEdit(map);
    if (keep) { S.reading.marks[sq] = keep; board.setMarks(S.reading.marks); }
  };
  buildPalette();
  coach = createCoach({
    esc, info, replay, apply: (fen, u) => JSON.parse(W.apply_uci(fen, u)), nodes: () => 250000,
    changed: () => { if (S.tab === 'play') { renderCoach(); render(); } },
  });
  review = createReview(trainingContext('review'));
  trainer = createTrainer(trainingContext('puzzles'));
  lessons = createLessons(trainingContext('lessons'));
  progress = createProgress(trainingContext('progress'));
  library = createLibrary(trainingContext('games'));
  many = createMany({ ...trainingContext('many'), library });
  bindUi();
  review.bind();
  trainer.bind();
  lessons.bind();
  progress.bind();
  library.bind();
  many.bind();
  restore(store.get('session', null));
  syncEditControls();
  validateSetup();
  syncControls();
  setSetupSub(S.setupSub);
  setTab(location.hash.slice(1) || 'setup', { push: false });
  renderLichessNote();
  finishLichessSignIn().then((r) => { if (r?.ok) toast(`Signed in to lichess${r.user ? ` as ${r.user}` : ''}`); else if (r?.error) toast(r.error); });
  renderEngineChip();
  engineAvailability().then(() => renderEngineChip());
  window.__retro = { S, W, board, match, online, info, analyst, bot, grader, evalCache, engineSettings, updateEngineSettings, review, coach, trainer, lessons, progress, library, many, drills: lessons.drills, openings: lessons.openings };
}

start();
