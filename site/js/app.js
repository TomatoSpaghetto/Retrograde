// Retrograde — main page script. Chess rules, the solver and the image reader are Rust (WebAssembly).
import init, * as W from '../pkg/web.js';
import { Board, placementToMap, mapToPlacement, miniBoard, sqFR } from './board.js';
import { PIECES } from './pieces.js';
import { Engine, LEVELS, formatEval, winPct } from './engine.js';
import { Grader } from './grader.js';
import { GuidedSearch } from './guide.js';

const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fenKey = (f) => (f || '').split(' ').slice(0, 4).join(' ');
const fmt = (n) => Number(n).toLocaleString('en-US');
const store = {
  get(k, d) { try { const v = localStorage.getItem('retrograde.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('retrograde.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

let FEAT = { retro: false, vision: false };
let board;
const bot = new Engine('bot');
const analyst = new Engine('analyst');
const grader = new Grader();

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const S = {
  tab: 'setup', setupSub: 'shot', src: 'screenshot',
  setupFen: START,
  edit: { stm: 'w', castle: { K: true, Q: true, k: true, q: true }, ep: '-' },
  loaded: null, // {start_fen, moves, pick}
  game: null, // {start, moves:[{u,s,fen}], ply}
  opp: 'engine', userColor: 'w', level: 3, evalOn: true, arrowOn: false, linesOn: false,
  thinking: false, playGen: 0, hint: null,
  A: null, B: null, pathShow: 'B', side: 'w', match: 'exact', ignoreStm: false,
  traceMode: 'both', pathMode: 'both',
  orientation: 'white',
  replay: null, // {owner, gid, ply}
  results: { trace: null, path: null },
  workers: { trace: [], path: [] },
  guides: { trace: null, path: null },
  shot: null, reading: null,
};

// ---------------------------------------------------------------------------
// Chess helpers (Rust)
// ---------------------------------------------------------------------------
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

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}

async function copyText(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied`); return; } catch { /* fall back */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  toast(ok ? `${what} copied` : `Couldn't copy here. Select the text and copy it yourself.`);
}

function setSeg(segId, attr, value) {
  for (const b of $$(`#${segId} button`)) b.setAttribute('aria-selected', String(b.dataset[attr] === value));
}

// ---------------------------------------------------------------------------
// Tabs and rendering
// ---------------------------------------------------------------------------
function setTab(t, { push = true } = {}) {
  if (!['setup', 'play', 'trace', 'path'].includes(t)) t = 'setup';
  S.tab = t;
  for (const b of $$('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === t));
  for (const p of $$('[data-pane]')) p.hidden = p.dataset.pane !== t;
  if (push && location.hash !== '#' + t) history.replaceState(null, '', '#' + t);
  if (t === 'play' && !S.game) newGame();
  if (t === 'trace') renderTraceTarget();
  if (t === 'path') renderSlots();
  render();
  analyze();
}

function render() {
  if (!board) return;
  board.setArrows([]);
  $('navs').hidden = true;
  const rep = S.replay && S.replay.owner === S.tab ? S.replay : null;
  if (rep) renderReplay(rep);
  else if (S.tab === 'setup') renderSetupBoard();
  else if (S.tab === 'play') renderPlay();
  else if (S.tab === 'trace') renderStatic(S.setupFen, 'Target position');
  else if (S.tab === 'path') {
    const fen = S.pathShow === 'A' ? S.A : S.B;
    renderStatic(fen || S.setupFen, fen ? (S.pathShow === 'A' ? 'Position A' : 'Position B') : 'Set-up position');
  }
  board.setOrientation(S.orientation);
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

// ---------------------------------------------------------------------------
// Set up
// ---------------------------------------------------------------------------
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

/** Sets the set-up position from outside (moves, screenshot, FEN box) and syncs the editor controls. */
function setSetupFen(fen, { keepReading = false } = {}) {
  const parts = fen.trim().split(/\s+/);
  const map = placementToMap(parts[0]);
  S.edit.stm = parts[1] === 'b' ? 'b' : 'w';
  const c = parts[2] || '-';
  S.edit.castle = { K: c.includes('K'), Q: c.includes('Q'), k: c.includes('k'), q: c.includes('q') };
  S.edit.ep = parts[3] && parts[3] !== '-' ? parts[3] : '-';
  S.setupFen = `${mapToPlacement(map)} ${S.edit.stm} ${c} ${S.edit.ep} ${parts[4] || 0} ${parts[5] || 1}`;
  if (!keepReading) S.reading = null;
  syncEditControls();
  validateSetup();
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
  // En passant: a pawn of the side that just moved stands on its 4th rank with two empty squares behind it.
  const sel = $('epSel');
  const opts = ['-'];
  for (let f = 0; f < 8; f++) {
    const file = 'abcdefgh'[f];
    if (S.edit.stm === 'w' && map.get(file + '5') === 'p' && !map.get(file + '6') && !map.get(file + '7')) opts.push(file + '6');
    if (S.edit.stm === 'b' && map.get(file + '4') === 'P' && !map.get(file + '3') && !map.get(file + '2')) opts.push(file + '3');
  }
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
    const mv = pick > 0 ? moves[pick - 1].u : null;
    board.mode = 'view';
    board.setMarks({});
    board.setFen(fen, { lastMove: mv ? [mv.slice(0, 2), mv.slice(2, 4)] : null, check: info(fen).check });
    $('status').textContent = statusForSetup();
    return;
  }
  board.mode = S.setupSub === 'edit' ? 'edit' : 'view';
  board.setFen(S.setupFen, { animate: false });
  board.setMarks(S.reading?.marks || {});
  $('status').textContent = statusForSetup();
}

function buildPalette() {
  const pal = $('palette');
  const tools = ['K', 'Q', 'R', 'B', 'N', 'P', null, 'k', 'q', 'r', 'b', 'n', 'p', 'x'];
  const names = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
  pal.innerHTML = tools.map((t) => {
    if (t === null) return `<button data-tool="" aria-pressed="true" aria-label="Move pieces" title="Move pieces"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/></svg></button>`;
    if (t === 'x') return `<button data-tool="x" aria-pressed="false" aria-label="Eraser" title="Eraser">✕</button>`;
    const nm = (t === t.toUpperCase() ? 'White ' : 'Black ') + names[t.toUpperCase()];
    return `<button data-tool="${t}" aria-pressed="false" aria-label="${nm}" title="${nm}" style="background-image:url('${PIECES[t]}')"></button>`;
  }).join('');
  pal.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = b.dataset.tool || null;
    if (t && t !== 'x') {
      // Dragging a palette piece onto the board places it; a tap selects it as the tool.
      const sx = e.clientX, sy = e.clientY;
      const mv = (ev) => {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
          window.removeEventListener('pointermove', mv);
          window.removeEventListener('pointerup', up);
          if (S.setupSub !== 'edit') setSetupSub('edit');
          board.dragIn(ev, t);
        }
      };
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); selectTool(t); };
      window.addEventListener('pointermove', mv);
      window.addEventListener('pointerup', up);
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
  if (!text.trim()) { msg.className = 'msg warn'; msg.textContent = 'Paste some moves, a PGN or a FEN first.'; return; }
  const r = JSON.parse(W.parse_game(text));
  if (!r.ok) { msg.className = 'msg bad'; msg.textContent = r.error; return; }
  S.loaded = { start_fen: r.start_fen, moves: r.moves, pick: r.moves.length };
  const n = r.moves.length;
  msg.className = 'msg ' + (r.error ? 'warn' : 'good');
  msg.textContent = (n ? `Loaded ${n} move${n === 1 ? '' : 's'}.` : 'Loaded the position.') + (r.error ? ' ' + r.error : '') + (r.warnings?.length ? ' ' + r.warnings.join(' ') : '');
  $('movesPick').hidden = n === 0;
  $('movesSlider').max = n;
  pickLoaded(n);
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

// ----- screenshots -----------------------------------------------------------
let visionWorker = null;
let visionSeq = 0;
const visionWait = new Map();
function vision(type, payload, transfer = []) {
  if (!visionWorker) {
    visionWorker = new Worker(new URL('./vision-worker.js', import.meta.url), { type: 'module' });
    visionWorker.onmessage = (e) => { visionWait.get(e.data.id)?.(e.data.result); visionWait.delete(e.data.id); };
  }
  const id = ++visionSeq;
  return new Promise((resolve) => {
    visionWait.set(id, resolve);
    visionWorker.postMessage({ id, type, ...payload }, transfer);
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

// ---------------------------------------------------------------------------
// Play
// ---------------------------------------------------------------------------
function newGame(start = S.setupFen, moves = []) {
  const inf = info(start);
  if (!inf.ok) { toast(inf.error); return; }
  S.playGen++;
  bot.stop();
  S.thinking = false;
  S.hint = null;
  S.game = { start: inf.fen, moves: moves.slice(), ply: moves.length };
  if (S.opp === 'engine') S.orientation = S.userColor === 'w' ? 'white' : 'black';
  $('playMsg').textContent = '';
  if (S.tab === 'play') { render(); afterMove(); }
}

const gameFen = () => (S.game.ply === 0 ? S.game.start : S.game.moves[S.game.ply - 1].fen);

function gameOver(fen) {
  const inf = info(fen);
  if (inf.outcome?.kind === 'checkmate') return `Checkmate. ${turnName(inf.outcome.winner)} wins.`;
  if (inf.outcome?.kind === 'stalemate') return 'Stalemate. It\'s a draw.';
  if (inf.outcome?.kind === 'insufficient') return 'Draw: neither side can checkmate.';
  if (inf.halfmoves >= 100) return 'Draw by the 50-move rule.';
  const keys = [S.game.start, ...S.game.moves.slice(0, S.game.ply).map((m) => m.fen)].map(fenKey);
  const k = fenKey(fen);
  if (keys.filter((x) => x === k).length >= 3) return 'Draw by threefold repetition.';
  return null;
}

function renderPlay() {
  const fen = gameFen();
  const inf = info(fen);
  const last = S.game.ply > 0 ? S.game.moves[S.game.ply - 1].u : null;
  const over = gameOver(fen);
  board.mode = 'play';
  board.setMarks({});
  board.setFen(fen, { lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null, check: inf.check });
  const userTurn = S.opp === 'none' || inf.turn === S.userColor;
  board.setLegal(!over && !S.thinking && userTurn ? { color: S.opp === 'none' ? 'both' : S.userColor, dests: destsOf(inf), onMove: userMove } : null);
  const arrows = [];
  if (S.hint && S.hint.fen === fen) arrows.push({ from: S.hint.u.slice(0, 2), to: S.hint.u.slice(2, 4), cls: 'a-hint' });
  if (S.arrowOn && S.analysis?.fen === fen && S.analysis.best) arrows.push({ from: S.analysis.best.slice(0, 2), to: S.analysis.best.slice(2, 4), cls: 'a-main', opacity: 0.8 });
  board.setArrows(arrows);
  $('navs').hidden = false;
  let status;
  if (over) status = over;
  else if (S.thinking) status = 'Stockfish is thinking…';
  else if (S.opp === 'engine') status = inf.turn === S.userColor ? 'Your move' : `${turnName(inf.turn)} to move`;
  else status = `${turnName(inf.turn)} to move`;
  $('status').textContent = status;
  $('playMoves').innerHTML = moveListHtml(S.game.start, S.game.moves, S.game.ply);
  // Scroll only the move list itself. scrollIntoView() would also scroll the page,
  // which jumps the screen down whenever the list sits below the fold.
  const box = $('playMoves');
  const cur = box.querySelector('.cur');
  if (cur) {
    const b = box.getBoundingClientRect();
    const c = cur.getBoundingClientRect();
    if (c.top < b.top || c.bottom > b.bottom) box.scrollTop += c.top - b.top - (b.height - c.height) / 2;
  }
}

function userMove(u) {
  const r = JSON.parse(W.apply_uci(gameFen(), u));
  if (!r.ok) return;
  S.game.moves.length = S.game.ply;
  S.game.moves.push({ u, s: r.san, fen: r.fen });
  S.game.ply++;
  S.hint = null;
  render();
  afterMove();
}

function afterMove() {
  if (!S.game || S.tab !== 'play') return;
  const fen = gameFen();
  const inf = info(fen);
  if (S.opp === 'engine' && !gameOver(fen) && inf.turn !== S.userColor && S.game.ply === S.game.moves.length) engineMove();
  analyze();
}

function engineMove() {
  const gen = ++S.playGen;
  const fen = gameFen();
  const lv = LEVELS[S.level];
  S.thinking = true;
  render();
  bot.go(fen, { ...lv.limits, options: lv.opts }).then((r) => {
    if (gen !== S.playGen) return;
    S.thinking = false;
    if (!r.best) { render(); return; }
    const res = JSON.parse(W.apply_uci(fen, r.best));
    if (!res.ok) { render(); return; }
    S.game.moves.length = S.game.ply;
    S.game.moves.push({ u: r.best, s: res.san, fen: res.fen });
    S.game.ply++;
    render();
    analyze();
  }).catch((err) => {
    S.thinking = false;
    $('playMsg').className = 'msg bad';
    $('playMsg').textContent = 'Stockfish couldn\'t start: ' + err.message;
    render();
  });
}

function takeback() {
  if (!S.game || !S.game.moves.length) return;
  S.playGen++;
  bot.stop();
  S.thinking = false;
  let n = 1;
  if (S.opp === 'engine') {
    const turnAtEnd = info(gameFen()).turn;
    n = turnAtEnd === S.userColor ? 2 : 1;
  }
  S.game.moves.length = Math.max(0, S.game.ply - n);
  S.game.ply = S.game.moves.length;
  render();
  afterMove();
}

async function hint() {
  if (!S.game) return;
  const fen = gameFen();
  $('playMsg').className = 'msg muted';
  $('playMsg').textContent = 'Thinking about a hint…';
  try {
    const r = await analyst.go(fen, { movetime: 1200 });
    if (!r.best || gameFen() !== fen) { $('playMsg').textContent = ''; return; }
    const mv = info(fen).legal.find((m) => m.u === r.best);
    S.hint = { fen, u: r.best };
    $('playMsg').textContent = `Hint: ${mv ? mv.s : r.best}`;
    render();
  } catch (err) { $('playMsg').textContent = 'Stockfish couldn\'t start: ' + err.message; }
  analyze();
}

// ----- live analysis (eval bar, arrow, lines) ---------------------------------
function analyze() {
  const want = S.tab === 'play' && S.game && (S.evalOn || S.arrowOn || S.linesOn) && !(S.replay && S.replay.owner === 'play');
  $('engineLines').hidden = !(S.tab === 'play' && S.linesOn);
  if (!want) { analyst.stop(); updateEvalBar(); return; }
  const fen = gameFen();
  if (gameOver(fen)) { analyst.stop(); S.analysis = { fen, ev: terminalEval(fen), best: null, lines: [] }; updateEvalBar(); return; }
  if (S.analysis?.fen === fen && S.analysis.running) return;
  S.analysis = { fen, ev: null, best: null, lines: [], running: true };
  const legal = info(fen).legal;
  let lastDraw = 0;
  analyst.go(fen, { depth: 22, multipv: S.linesOn ? 3 : 1 }, (inf, lines) => {
    if (S.analysis?.fen !== fen) return;
    S.analysis.ev = { cp: lines[0]?.cp, mate: lines[0]?.mate };
    S.analysis.best = lines[0]?.pv?.[0] || null;
    S.analysis.lines = lines;
    const now = performance.now();
    if (now - lastDraw > 150) { lastDraw = now; drawAnalysis(legal); }
  }).then(() => { if (S.analysis?.fen === fen) { S.analysis.running = false; drawAnalysis(legal); } }).catch((err) => {
    if (S.analysis?.fen === fen) S.analysis.running = false;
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
  } else if (S.tab === 'play' && S.evalOn && S.analysis?.fen === gameFen()) ev = S.analysis.ev;
  bar.classList.toggle('off', !ev);
  bar.classList.toggle('flip', S.orientation === 'black');
  const w = ev ? winPct(ev) : 50;
  bar.querySelector('.fill').style.height = `${w}%`;
  const label = ev ? formatEval(ev) : '';
  const whiteAhead = w >= 50;
  const lo = bar.querySelector('.lo'), hi = bar.querySelector('.hi');
  // The label sits at the end of the bar belonging to the side that's ahead.
  const whiteEnd = S.orientation === 'black' ? hi : lo;
  const blackEnd = S.orientation === 'black' ? lo : hi;
  whiteEnd.textContent = whiteAhead ? label : '';
  blackEnd.textContent = whiteAhead ? '' : label;
  whiteEnd.style.color = '#2b2e33';
  blackEnd.style.color = '#f1f1ef';
}

// ---------------------------------------------------------------------------
// Solver runs (How did we get here? / A → B)
// ---------------------------------------------------------------------------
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

/** Parses a search time such as "45", "45s", "2m" or "1.5 min" into milliseconds, or null if it isn't one. */
function parseSearchTime(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?)?\s*$/i.exec(String(text));
  if (!m) return null;
  const unit = (m[2] || 's').toLowerCase();
  const ms = Math.round(parseFloat(m[1]) * (unit.startsWith('m') ? 60000 : 1000));
  return ms >= 5000 && ms <= 3600000 ? ms : null;
}

/** How many guided games to aim for at a given search time: 3 at 10 s, 6 at 30 s, 8 at 1 min, 12 at 3 min, then one more per extra minute. */
function guidedCountFor(ms) {
  const pts = [[10000, 3], [30000, 6], [60000, 8], [180000, 12]];
  if (ms <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (ms <= pts[i][0]) {
      const [t0, c0] = pts[i - 1], [t1, c1] = pts[i];
      return Math.round(c0 + (c1 - c0) * (ms - t0) / (t1 - t0));
    }
  }
  return Math.min(30, 12 + Math.floor((ms - 180000) / 60000));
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
  if (time == null) { toast('Search time: type seconds (45), or add s or m (45s, 2m, 1.5 min). Between 5 seconds and 1 hour.'); return; }
  stopSearch(owner, { silent: true });
  grader.cancelAll();
  if (S.replay?.owner === owner) S.replay = null;
  const mode = isPath ? S.pathMode : S.traceMode;
  const opts = isPath ? { ignore_side_to_move: S.ignoreStm, pieces_anywhere: S.match === 'loose' } : {};
  const run = {
    owner, start: start ? info(start).fen : START, target: ti.fen, mode, opts, time,
    games: [], reach: null, reports: {}, progress: {}, status: 'checking', sort: 'grade', error: null,
    side: isPath ? S.side : null, t0: performance.now(),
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
  const modes = mode === 'both' ? ['shortest', 'realistic'] : [mode];
  await Promise.all(modes.map(async (m) => {
    const req = { start_fen: start ? run.start : null, target_fen: run.target, mode: m, max_solutions: 20, time_limit_ms: time, match_opts: opts };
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
  if (mode !== 'shortest' && run.status === 'searching' && FEAT.guide) await runGuided(run);
  if (S.results[owner] !== run) return;
  if (run.status === 'searching') finishRun(run, 'done');
}

/** Stockfish-guided games: the engine chooses, the solver keeps the target reachable. */
async function runGuided(run) {
  const owner = run.owner;
  const sr = run.reports.shortest;
  let base = sr?.shortest_plies ?? null;
  if (base == null) {
    const lens = run.games.filter((g) => !g.kinds.has('yours')).map((g) => g.plies);
    base = lens.length ? Math.min(...lens) : run.reach.lower_bound_plies;
  }
  const count = guidedCountFor(run.time);
  const known = run.games.filter((g) => !g.kinds.has('yours')).sort((a, b) => a.plies - b.plies)[0];
  const gs = new GuidedSearch();
  S.guides[owner] = gs;
  run.guided = { done: 0, total: count, step: 0, budget: base };
  renderResults(owner);
  try {
    await gs.run({
      start: run.start, target: run.target, opts: run.opts, base, count, witness: known ? known.uci : null,
      after: (fen, u) => JSON.parse(W.apply_uci(fen, u)).fen,
      onGame: (line) => { if (S.results[owner] === run) { addGames(run, [{ uci: line, plies: line.length, plan_id: -1, score: 0 }], 'guided'); throttledResults(owner); } },
      onProgress: (p) => { if (S.results[owner] === run) { run.guided = p; throttledResults(owner); } },
    });
  } catch { /* stopped */ }
  if (S.guides[owner] === gs) S.guides[owner] = null;
  run.guided = null;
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
  addGames(run, [{ uci: mv.map((m) => m.u), san: mv.map((m) => m.s), plies: mv.length, plan_id: -1, score: 0 }], 'yours');
}

function addGames(run, sols, kind) {
  let added = false;
  for (const s of sols || []) {
    const id = s.uci.join(' ');
    let g = run.games.find((x) => x.id === id);
    if (!g) {
      const line = replay(run.start, s.uci);
      if (line.length !== s.uci.length) continue;
      g = { id, gid: run.games.length + 1, uci: s.uci, san: line.map((m) => m.s), fens: line.map((m) => m.fen), plies: s.uci.length, plan: s.plan_id, score: s.score, kinds: new Set(), grade: null };
      run.games.push(g);
      added = true;
    }
    g.kinds.add(kind);
  }
  if (added && run.status !== 'searching' && run.status !== 'checking') gradeRun(run);
  else if (added) gradeRun(run);
}

function gradeRun(run) {
  for (const g of run.games) {
    if (g.grade || g.grading) continue;
    g.grading = true;
    grader.grade([run.start, ...g.fens], (d, t) => { g.gradeStep = d / t; throttledResults(run.owner); })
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

function sortedGames(run) {
  const gs = run.games.slice();
  if (run.sort === 'length') gs.sort((a, b) => a.plies - b.plies || (b.grade?.accuracy ?? -1) - (a.grade?.accuracy ?? -1));
  else gs.sort((a, b) => (b.grade?.accuracy ?? -1) - (a.grade?.accuracy ?? -1) || a.plies - b.plies);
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
    const gl = gd ? `<span>Stockfish-guided search: pass ${Math.min(gd.done + 1, gd.total)} of ${gd.total}${gd.step ? ` · ply ${gd.step} of up to ${gd.budget}` : ''}</span>` : '';
    html += `<div class="progress">${prog.length || !gd ? lines : ''}${gl}<div class="bar"><i></i></div></div>`;
  }
  if (run.status === 'stopped') html += `<p class="msg warn">Stopped. Showing what was found before you stopped it.</p>`;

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
    html += `<div class="sortbar"><span>Sort by</span><div class="seg" data-sort-owner="${owner}"><button data-sort="grade" aria-selected="${run.sort === 'grade'}">Best graded</button><button data-sort="length" aria-selected="${run.sort === 'length'}">Shortest</button></div></div>`;
    if (run.gradeErr) html += `<p class="msg warn small">Couldn't grade: ${esc(run.gradeErr)}</p>`;
    else if (pending) html += `<p class="msg muted small">Grading with Stockfish: ${run.games.length - pending} of ${run.games.length} done.</p>`;
    html += `<ol class="games">`;
    for (const g of sortedGames(run)) {
      const active = S.replay?.owner === owner && S.replay.gid === g.gid;
      const tags = [];
      if (g.kinds.has('yours')) tags.push('<span class="tag yours">Your game</span>');
      if (g.kinds.has('shortest')) tags.push('<span class="tag short">Shortest</span>');
      if (g.kinds.has('realistic')) tags.push('<span class="tag real">Realistic</span>');
      if (g.kinds.has('guided')) tags.push('<span class="tag guided">Engine-guided</span>');
      if (sr?.plan_count > 1 && g.plan >= 0 && g.kinds.has('shortest')) tags.push(`<span class="tag">Plan ${g.plan + 1}</span>`);
      let grade = `<span class="grade muted"><small>${g.gradeErr ? 'not graded' : g.grading ? `grading ${Math.round((g.gradeStep || 0) * 100)}%` : 'waiting to grade'}</small></span>`;
      if (g.grade) {
        const G = g.grade;
        const flags = [G.blunders && `${G.blunders} blunder${G.blunders > 1 ? 's' : ''}`, G.mistakes && `${G.mistakes} mistake${G.mistakes > 1 ? 's' : ''}`].filter(Boolean).join(', ');
        grade = `<span class="grade" title="Average move accuracy from Stockfish">${Math.round(G.accuracy)}%<small>W ${Math.round(G.white ?? 0)} · B ${Math.round(G.black ?? 0)}${flags ? ' · ' + flags : ''}</small></span>`;
      }
      html += `<li class="game${active ? ' active' : ''}" data-gid="${g.gid}">
        <div class="g-head">${tags.join('')}<span class="g-len">${plyText(g.plies)}</span>${grade}</div>
        <p class="g-moves">${sanHtml(run.start, g.san, isPath ? run.side : null)}</p>
        <div class="row"><button data-act="replay">${active ? 'Replaying' : 'Replay'}</button><button data-act="pgn">Copy PGN</button><button data-act="play">Play it out</button></div>
      </li>`;
    }
    html += `</ol>`;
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
  } else if (act.dataset.act === 'pgn') {
    copyText(W.to_pgn(run.start, JSON.stringify(g.uci), owner === 'path' ? 'Retrograde A to B' : 'Retrograde proof game'), 'PGN');
  } else if (act.dataset.act === 'play') {
    S.replay = null;
    const moves = g.uci.map((u, i) => ({ u, s: g.san[i], fen: g.fens[i] }));
    S.opp = 'none';
    setSeg('oppSeg', 'opp', 'none');
    $('engineOpts').hidden = true;
    newGame(run.start, moves);
    setTab('play');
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
  $('traceTarget').innerHTML = `${miniBoard(S.setupFen, { orientation: S.orientation, size: 120 })}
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

// ---------------------------------------------------------------------------
// Navigation and keyboard
// ---------------------------------------------------------------------------
function nav(where) {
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
    render();
    analyze();
    return;
  }
  if (S.tab === 'setup' && S.setupSub === 'moves' && S.loaded) {
    const n = S.loaded.moves.length;
    pickLoaded({ first: 0, prev: S.loaded.pick - 1, next: S.loaded.pick + 1, last: n }[where]);
  }
}

// ---------------------------------------------------------------------------
// Hot-reload state
// ---------------------------------------------------------------------------
function snapshotState() {
  return {
    tab: S.tab, setupSub: S.setupSub, src: S.src, setupFen: S.setupFen, orientation: S.orientation,
    game: S.game ? { start: S.game.start, moves: S.game.moves, ply: S.game.ply } : null,
    opp: S.opp, userColor: S.userColor, level: S.level, evalOn: S.evalOn, arrowOn: S.arrowOn, linesOn: S.linesOn,
    A: S.A, B: S.B, side: S.side, match: S.match, ignoreStm: S.ignoreStm, traceMode: S.traceMode, pathMode: S.pathMode,
    movesText: $('movesText').value,
  };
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

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function bindUi() {
  for (const b of $$('.tabs button')) b.addEventListener('click', () => setTab(b.dataset.tab));
  $('setupSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-sub]'); if (b) setSetupSub(b.dataset.sub); });
  $('srcSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-src]');
    if (!b) return;
    S.src = b.dataset.src;
    setSeg('srcSeg', 'src', S.src);
    if (S.shot) { if (S.src === 'photo') defaultQuad('Drag the four handles onto the corners of the playing area (not the frame), then press Read position.'); else findBoard(); }
  });
  $('drop').addEventListener('click', (e) => { if (e.target.tagName !== 'INPUT') $('file').click(); });
  $('file').addEventListener('change', (e) => { loadImageFile(e.target.files[0]); e.target.value = ''; });
  for (const ev of ['dragenter', 'dragover']) $('drop').addEventListener(ev, (e) => { e.preventDefault(); $('drop').classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) $('drop').addEventListener(ev, () => $('drop').classList.remove('over'));
  $('drop').addEventListener('drop', (e) => { e.preventDefault(); loadImageFile(e.dataTransfer.files[0]); });
  window.addEventListener('dragover', (e) => { if (S.tab === 'setup') e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (S.tab === 'setup' && e.dataTransfer?.files?.[0]) { e.preventDefault(); loadImageFile(e.dataTransfer.files[0]); } });
  document.addEventListener('paste', (e) => {
    if (S.tab !== 'setup') return;
    const items = [...(e.clipboardData?.items || [])];
    const img = items.find((i) => i.type.startsWith('image/'));
    if (img) { e.preventDefault(); if (S.setupSub !== 'shot') setSetupSub('shot'); loadImageFile(img.getAsFile()); return; }
    const tag = document.activeElement?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    const text = e.clipboardData?.getData('text');
    if (text && text.trim()) { e.preventDefault(); setSetupSub('moves'); $('movesText').value = text; loadMoves(); }
  });
  $('findBoard').addEventListener('click', findBoard);
  $('readBoard').addEventListener('click', readBoard);
  $('clearShot').addEventListener('click', () => { S.shot = null; $('shot').hidden = true; $('drop').hidden = false; $('quadSvg').innerHTML = ''; });
  bindQuadDrag();
  $('rotateRead').addEventListener('click', rotateReading);
  $('learnRead').addEventListener('click', learnReading);

  $('loadMoves').addEventListener('click', loadMoves);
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
    if (t === 'play') { setTab('play'); newGame(); }
    else if (t === 'path') {
      if (!S.A) S.A = info(S.setupFen).fen; else S.B = info(S.setupFen).fen;
      S.pathShow = S.B ? 'B' : 'A';
      setTab('path');
      toast(S.B ? 'Set as B' : 'Set as A. Now set up B and press Use in A → B again.');
    } else setTab(t);
  });
  document.addEventListener('click', (e) => { if (e.target.closest('[data-goto-setup]')) setTab('setup'); });

  // play
  $('oppSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-opp]');
    if (!b) return;
    S.opp = b.dataset.opp;
    setSeg('oppSeg', 'opp', S.opp);
    $('engineOpts').hidden = S.opp !== 'engine';
    S.playGen++; bot.stop(); S.thinking = false;
    render(); afterMove();
  });
  $('colorSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    S.userColor = b.dataset.color;
    setSeg('colorSeg', 'color', S.userColor);
    S.orientation = S.userColor === 'w' ? 'white' : 'black';
    S.playGen++; bot.stop(); S.thinking = false;
    render(); afterMove();
  });
  $('level').addEventListener('input', (e) => { S.level = +e.target.value; $('levelOut').textContent = LEVELS[S.level].label; snapshot(); });
  for (const [id, key] of [['evalOn', 'evalOn'], ['arrowOn', 'arrowOn'], ['linesOn', 'linesOn']]) {
    $(id).addEventListener('change', (e) => { S[key] = e.target.checked; if (S.analysis) S.analysis.running = false; analyst.stop(); render(); analyze(); });
  }
  $('newGame').addEventListener('click', () => newGame());
  $('takeback').addEventListener('click', takeback);
  $('hint').addEventListener('click', hint);
  $('playMoves').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ply]');
    if (!b) return;
    S.game.ply = +b.dataset.ply;
    S.playGen++; bot.stop(); S.thinking = false;
    render(); analyze();
  });
  $('copyPgn').addEventListener('click', () => S.game && copyText(W.to_pgn(S.game.start, JSON.stringify(S.game.moves.map((m) => m.u)), 'Retrograde game'), 'PGN'));
  $('copyFen').addEventListener('click', () => S.game && copyText(gameFen(), 'FEN'));

  // trace / path
  $('traceMode').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) { S.traceMode = b.dataset.mode; setSeg('traceMode', 'mode', S.traceMode); } });
  $('pathMode').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) { S.pathMode = b.dataset.mode; setSeg('pathMode', 'mode', S.pathMode); } });
  $('traceRun').addEventListener('click', () => runSearch('trace'));
  $('pathRun').addEventListener('click', () => runSearch('path'));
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

  // board bar
  $('flip').addEventListener('click', () => { S.orientation = S.orientation === 'white' ? 'black' : 'white'; render(); if (S.tab === 'trace') renderTraceTarget(); if (S.tab === 'path') renderSlots(); });
  $('navFirst').addEventListener('click', () => nav('first'));
  $('navPrev').addEventListener('click', () => nav('prev'));
  $('navNext').addEventListener('click', () => nav('next'));
  $('navLast').addEventListener('click', () => nav('last'));
  $('boardTheme').addEventListener('change', (e) => { document.documentElement.dataset.board = e.target.value; store.set('boardTheme', e.target.value); });
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'ArrowLeft') { nav('prev'); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { nav('next'); e.preventDefault(); }
    else if (e.key === 'Home') nav('first');
    else if (e.key === 'End') nav('last');
    else if (e.key === 'f' || e.key === 'F') $('flip').click();
  });
  window.addEventListener('hashchange', () => setTab(location.hash.slice(1), { push: false }));
}

function restore(st) {
  if (!st) return;
  try {
    Object.assign(S, {
      setupSub: st.setupSub || 'shot', src: st.src || 'screenshot', orientation: st.orientation || 'white',
      opp: st.opp || 'engine', userColor: st.userColor || 'w', level: st.level ?? 3,
      evalOn: st.evalOn ?? true, arrowOn: !!st.arrowOn, linesOn: !!st.linesOn,
      A: st.A || null, B: st.B || null, side: st.side || 'w', match: st.match || 'exact', ignoreStm: !!st.ignoreStm,
      traceMode: st.traceMode || 'both', pathMode: st.pathMode || 'both',
    });
    if (st.setupFen && info(st.setupFen).ok) setSetupFen(st.setupFen);
    if (st.game && info(st.game.start).ok) S.game = st.game;
    if (st.movesText) $('movesText').value = st.movesText;
  } catch { /* ignore bad saved state */ }
}

function syncControls() {
  setSeg('srcSeg', 'src', S.src);
  setSeg('oppSeg', 'opp', S.opp);
  setSeg('colorSeg', 'color', S.userColor);
  $('engineOpts').hidden = S.opp !== 'engine';
  $('level').value = S.level;
  $('levelOut').textContent = LEVELS[S.level].label;
  $('evalOn').checked = S.evalOn; $('arrowOn').checked = S.arrowOn; $('linesOn').checked = S.linesOn;
  setSeg('traceMode', 'mode', S.traceMode); setSeg('pathMode', 'mode', S.pathMode);
  setSeg('sideSeg', 'side', S.side); setSeg('matchSeg', 'match', S.match);
  $('ignoreStm').checked = S.ignoreStm;
  const theme = store.get('boardTheme', 'slate');
  $('boardTheme').value = theme;
  document.documentElement.dataset.board = theme;
}

async function start(hot) {
  try {
    await init();
  } catch (err) {
    $('board').innerHTML = `<div class="loading">Couldn't load the WebAssembly module: ${esc(err.message)}</div>`;
    return;
  }
  FEAT = JSON.parse(W.features());
  FEAT.guide = FEAT.retro && typeof W.retro_children === 'function';
  board = new Board($('board'));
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
  bindUi();
  restore(hot && Object.keys(hot).length ? hot : store.get('session', null));
  syncEditControls();
  validateSetup();
  syncControls();
  setSetupSub(S.setupSub);
  window.claude?.hot?.snapshot?.(() => snapshotState());
  setTab(location.hash.slice(1) || 'setup', { push: false });
  window.__retro = { S, W, board, info };
}

if (window.claude?.hot?.ready) window.claude.hot.ready(start);
else start(window.claude?.hot?.data ?? {});
