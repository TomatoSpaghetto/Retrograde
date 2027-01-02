import { pieceSrc, myLooks, onLooks } from './looks.js';

const FILES = 'abcdefgh';
export const sqName = (f, r) => FILES[f] + (r + 1);
export const sqFR = (s) => [s.charCodeAt(0) - 97, s.charCodeAt(1) - 49];
export const isWhite = (p) => p === p.toUpperCase();

export function placementToMap(fen) {
  const map = new Map();
  const rows = (fen || '').trim().split(/\s+/)[0].split('/');
  if (rows.length !== 8) return map;
  rows.forEach((row, i) => {
    let f = 0;
    const r = 7 - i;
    for (const ch of row) {
      if (/[1-8]/.test(ch)) f += +ch;
      else if (/[pnbrqkPNBRQK]/.test(ch) && f < 8) { map.set(sqName(f, r), ch); f++; }
    }
  });
  return map;
}

export function mapToPlacement(map) {
  const rows = [];
  for (let r = 7; r >= 0; r--) {
    let row = '', empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = map.get(sqName(f, r));
      if (p) { if (empty) row += empty; empty = 0; row += p; } else empty++;
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return rows.join('/');
}

const NS = 'http://www.w3.org/2000/svg';
const MARKS = ['uncertain', 'wild', 'hint', 'right', 'wrong'];

export class Board {
  constructor(root, opts = {}) {
    this.root = root;
    this.orientation = opts.orientation || 'white';
    this.mode = 'view';
    this.map = new Map();
    this.els = new Map();
    this.looks = null;
    onLooks(() => this.refreshPieces());
    this.movable = null;
    this.selected = null;
    this.lastMove = null;
    this.check = null;
    this.marks = {};
    this.arrows = [];
    this.badges = [];
    this.editTool = null;
    this.onEdit = null;
    this.onSquareClick = null;
    this.onSquareTap = null;
    this.build();
  }

  build() {
    this.root.classList.add('board');
    this.root.innerHTML = '';
    this.sqLayer = document.createElement('div');
    this.sqLayer.className = 'squares';
    this.sqEls = new Map();
    for (let i = 0; i < 64; i++) {
      const d = document.createElement('div');
      d.className = 'sq';
      this.sqLayer.appendChild(d);
    }
    this.pcLayer = document.createElement('div');
    this.pcLayer.className = 'pieces';
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.setAttribute('class', 'arrows');
    this.svg.setAttribute('viewBox', '0 0 8 8');
    this.promo = document.createElement('div');
    this.promo.className = 'promo';
    this.promo.hidden = true;
    this.root.append(this.sqLayer, this.pcLayer, this.svg, this.promo);
    this.layoutSquares();
    this.root.addEventListener('pointerdown', (e) => this.down(e));
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  xy(sq) {
    const [f, r] = sqFR(sq);
    return this.orientation === 'white' ? [f, 7 - r] : [7 - f, r];
  }
  sqAt(x, y) {
    if (x < 0 || x > 7 || y < 0 || y > 7) return null;
    return this.orientation === 'white' ? sqName(x, 7 - y) : sqName(7 - x, y);
  }
  sqFromEvent(e) {
    const rect = this.root.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * 8);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * 8);
    return this.sqAt(x, y);
  }

  layoutSquares() {
    const kids = this.sqLayer.children;
    this.sqEls.clear();
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const sq = this.sqAt(x, y);
        const el = kids[y * 8 + x];
        const [f, r] = sqFR(sq);
        el.dataset.sq = sq;
        el.className = 'sq ' + ((f + r) % 2 ? 'light' : 'dark');
        el.innerHTML = '';
        if (x === 0) el.insertAdjacentHTML('beforeend', `<span class="rk">${r + 1}</span>`);
        if (y === 7) el.insertAdjacentHTML('beforeend', `<span class="fl">${FILES[f]}</span>`);
        this.sqEls.set(sq, el);
      }
    }
    this.paintSquares();
  }

  setOrientation(o) {
    if (o === this.orientation) return;
    this.orientation = o;
    this.layoutSquares();
    for (const [sq, el] of this.els) this.place(el, sq, false);
    this.drawArrows();
    this.hidePromo();
  }
  flip() { this.setOrientation(this.orientation === 'white' ? 'black' : 'white'); }

  place(el, sq, animate = true) {
    const [x, y] = this.xy(sq);
    el.style.transition = animate ? '' : 'none';
    el.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
    if (!animate) { void el.offsetWidth; el.style.transition = ''; }
  }

  pieceUrl(p) {
    return pieceSrc(p, (this.looks || myLooks())[p === p.toUpperCase() ? 'w' : 'b']);
  }
  setLooks(looks) {
    this.looks = looks || null;
    this.refreshPieces();
  }
  refreshPieces() {
    for (const el of this.els.values()) el.style.backgroundImage = `url("${this.pieceUrl(el.dataset.p)}")`;
  }

  makePiece(p) {
    const el = document.createElement('div');
    el.className = 'pc';
    el.dataset.p = p;
    el.style.backgroundImage = `url("${this.pieceUrl(p)}")`;
    return el;
  }

  setFen(fen, { lastMove = null, check = null, animate = true } = {}) {
    const map = placementToMap(fen);
    const same = map.size === this.map.size && [...map].every(([sq, p]) => this.map.get(sq) === p);
    this.setMap(map, { animate });
    this.lastMove = lastMove;
    this.check = check;
    if (!same) { this.selected = null; this.hidePromo(); }
    this.paintSquares();
  }

  setMap(map, { animate = true } = {}) {
    const old = this.els;
    const next = new Map();
    const spare = [];
    for (const [sq, el] of old) {
      if (map.get(sq) === el.dataset.p) next.set(sq, el);
      else spare.push([sq, el]);
    }
    for (const [sq, p] of map) {
      if (next.has(sq)) continue;
      let best = -1, bestD = 99;
      const [f, r] = sqFR(sq);
      spare.forEach(([s2, el], i) => {
        if (el.dataset.p !== p) return;
        const [f2, r2] = sqFR(s2);
        const d = Math.max(Math.abs(f - f2), Math.abs(r - r2));
        if (d < bestD) { bestD = d; best = i; }
      });
      if (best >= 0 && animate) {
        const [from, el] = spare.splice(best, 1)[0];
        const drop = this.dropped;
        this.place(el, sq, !(drop && drop.from === from && drop.to === sq && performance.now() - drop.at < 1500));
        next.set(sq, el);
      } else {
        const el = this.makePiece(p);
        this.place(el, sq, false);
        this.pcLayer.appendChild(el);
        next.set(sq, el);
      }
    }
    for (const [, el] of spare) el.remove();
    this.els = next;
    this.map = new Map(map);
  }

  setLegal(movable) {
    this.movable = movable;
    if (this.selected && !this.canPick(this.selected)) this.selected = null;
    if (!movable) this.hidePromo();
    this.paintSquares();
  }

  canPick(sq) {
    const p = this.map.get(sq);
    const m = this.movable;
    return !!(p && m && m.dests.get(sq)?.length && (m.color === 'both' || (isWhite(p) ? 'w' : 'b') === m.color));
  }

  setMarks(marks) { this.marks = marks || {}; this.paintSquares(); }
  setArrows(arrows) { this.arrows = arrows || []; this.drawArrows(); }
  setBadges(badges) { this.badges = badges || []; this.drawArrows(); }

  paintSquares() {
    const dests = new Set();
    const caps = new Set();
    if (this.selected && this.movable) {
      for (const m of this.movable.dests.get(this.selected) || []) {
        dests.add(m.to);
        if (this.map.has(m.to) || m.c) caps.add(m.to);
      }
    }
    for (const [sq, el] of this.sqEls) {
      el.classList.toggle('last', !!this.lastMove && this.lastMove.includes(sq));
      el.classList.toggle('check', this.check === sq);
      el.classList.toggle('sel', this.selected === sq);
      el.classList.toggle('dest', dests.has(sq) && !caps.has(sq));
      el.classList.toggle('cap', caps.has(sq));
      for (const m of MARKS) el.classList.toggle(m, this.marks[sq] === m);
    }
  }

  drawArrows() {
    this.svg.innerHTML = '';
    for (const a of this.arrows) {
      const [x1, y1] = this.xy(a.from).map((v) => v + 0.5);
      const [x2, y2] = this.xy(a.to).map((v) => v + 0.5);
      const dx = x2 - x1, dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 0.01) continue;
      const ux = dx / len, uy = dy / len;
      const w = a.width || 0.16, head = 0.42, hw = 0.3;
      const bx = x2 - ux * head, by = y2 - uy * head;
      const sx = x1 + ux * 0.18, sy = y1 + uy * 0.18;
      const px = -uy, py = ux;
      const pts = [
        [sx + px * w / 2, sy + py * w / 2], [bx + px * w / 2, by + py * w / 2], [bx + px * hw, by + py * hw],
        [x2, y2], [bx - px * hw, by - py * hw], [bx - px * w / 2, by - py * w / 2], [sx - px * w / 2, sy - py * w / 2],
      ];
      const poly = document.createElementNS(NS, 'polygon');
      poly.setAttribute('points', pts.map((p) => p.map((v) => v.toFixed(3)).join(',')).join(' '));
      poly.setAttribute('class', 'arrow ' + (a.cls || 'a-main'));
      if (a.opacity) poly.style.opacity = a.opacity;
      this.svg.appendChild(poly);
    }
    for (const b of this.badges) {
      const [x, y] = this.xy(b.sq);
      if (b.icon) {
        const s = document.createElementNS(NS, 'svg');
        s.setAttribute('x', (x + 0.585).toFixed(3));
        s.setAttribute('y', (y + 0.015).toFixed(3));
        s.setAttribute('width', '0.4');
        s.setAttribute('height', '0.4');
        s.setAttribute('viewBox', '0 0 20 20');
        s.setAttribute('class', 'badge-icon');
        s.innerHTML = b.icon;
        this.svg.appendChild(s);
        continue;
      }
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'badge ' + (b.cls || ''));
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', (x + 0.84).toFixed(3));
      c.setAttribute('cy', (y + 0.16).toFixed(3));
      c.setAttribute('r', '0.19');
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', (x + 0.84).toFixed(3));
      t.setAttribute('y', (y + 0.165).toFixed(3));
      t.setAttribute('text-anchor', 'middle');
      t.setAttribute('dominant-baseline', 'central');
      t.textContent = b.text;
      g.append(c, t);
      this.svg.appendChild(g);
    }
  }

  down(e) {
    if (e.button === 1) return;
    const sq = this.sqFromEvent(e);
    if (!sq) return;
    if (!this.promo.hidden) { if (!e.target.closest?.('.promo-pick')) this.hidePromo(); return; }
    if (this.dragging && e.pointerType !== 'mouse') return;
    if (this.mode === 'edit') return this.editDown(e, sq);
    if (this.mode !== 'play' || !this.movable) { this.onSquareClick?.(sq); return; }
    e.preventDefault();
    if (this.selected && this.tryMove(this.selected, sq)) return;
    if (!this.canPick(sq)) { this.selected = null; this.paintSquares(); return; }
    const wasSelected = this.selected === sq;
    this.selected = sq;
    this.paintSquares();
    this.startDrag(e, sq, (target, moved) => {
      if (target && target !== sq && this.tryMove(sq, target)) return;
      if (!moved && wasSelected) this.selected = null;
      this.paintSquares();
    });
  }

  tryMove(from, to) {
    const list = (this.movable?.dests.get(from) || []).filter((m) => m.to === to);
    if (!list.length) return false;
    this.selected = null;
    if (list.length > 1 || list[0].p) {
      const at = [...this.map].map(([k, v]) => k + v).sort().join();
      this.showPromo(to, list, (m) => {
        const still = [...this.map].map(([k, v]) => k + v).sort().join() === at;
        if (this.mode === 'play' && still && this.movable?.dests.get(from)?.some((x) => x.u === m.u)) this.movable.onMove(m.u);
      });
    } else {
      this.movable.onMove(list[0].u);
    }
    this.paintSquares();
    return true;
  }

  showPromo(to, list, cb) {
    this.hidePromo();
    const white = to[1] === '8';
    const [x, y] = this.xy(to);
    const down = y === 0;
    this.promo.innerHTML = '';
    ['q', 'n', 'r', 'b'].forEach((role, i) => {
      const m = list.find((mm) => mm.p === role);
      if (!m) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'promo-pick';
      b.style.left = `${x * 12.5}%`;
      b.style.top = `${(down ? y + i : y - i) * 12.5}%`;
      b.style.backgroundImage = `url("${this.pieceUrl(white ? role.toUpperCase() : role)}")`;
      b.setAttribute('aria-label', 'Promote to ' + { q: 'queen', n: 'knight', r: 'rook', b: 'bishop' }[role]);
      const pick = (ev) => { ev.stopPropagation(); this.hidePromo(); cb(m); };
      b.addEventListener('pointerdown', pick);
      b.addEventListener('click', (ev) => { if (ev.detail === 0) pick(ev); });
      b.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); this.hidePromo(); } });
      this.promo.appendChild(b);
    });
    this.promo.hidden = false;
    this.promo.querySelector('button')?.focus({ preventScroll: true });
    this.promoAway = (ev) => { if (!this.root.contains(ev.target)) this.hidePromo(); };
    document.addEventListener('pointerdown', this.promoAway, true);
  }
  hidePromo() {
    if (this.promoAway) { document.removeEventListener('pointerdown', this.promoAway, true); this.promoAway = null; }
    if (this.promo.hidden && !this.promo.firstChild) return;
    this.promo.hidden = true;
    this.promo.innerHTML = '';
  }

  startDrag(e, sq, done, piece = null) {
    const rect = this.root.getBoundingClientRect();
    const size = rect.width / 8;
    const el = sq ? this.els.get(sq) : null;
    let ghost = null;
    const sx = e.clientX, sy = e.clientY, id = e.pointerId;
    let moved = false;
    this.dragging = true;
    const mine = (ev) => ev.pointerId == null || id == null || ev.pointerId === id;
    const move = (ev) => {
      if (!mine(ev)) return;
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
      if (!moved) {
        moved = true;
        ghost = this.makePiece(piece || el.dataset.p);
        ghost.classList.add('ghost');
        ghost.style.width = ghost.style.height = size + 'px';
        document.body.appendChild(ghost);
        if (el) el.classList.add('lifted');
      }
      ghost.style.transform = `translate(${ev.clientX - size / 2}px, ${ev.clientY - size / 2}px)`;
      const over = this.sqFromEvent(ev);
      for (const [s, sqEl] of this.sqEls) sqEl.classList.toggle('hover', s === over);
    };
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      for (const sqEl of this.sqEls.values()) sqEl.classList.remove('hover');
      if (ghost) ghost.remove();
      if (el) el.classList.remove('lifted');
      this.dragging = false;
    };
    const up = (ev) => {
      if (!mine(ev)) return;
      finish();
      const r = this.root.getBoundingClientRect();
      const inside = ev.clientX >= r.left && ev.clientX < r.right && ev.clientY >= r.top && ev.clientY < r.bottom;
      const target = inside ? this.sqFromEvent(ev) : null;
      if (moved && sq && target && target !== sq) this.dropped = { from: sq, to: target, at: performance.now() };
      done(target, moved || !!piece);
    };
    const cancel = (ev) => {
      if (!mine(ev)) return;
      finish();
      this.paintSquares();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    if (piece) move({ clientX: sx + 10, clientY: sy + 10 }), move(e);
  }

  editDown(e, sq) {
    e.preventDefault();
    const p = this.map.get(sq);
    const commit = () => { this.setMap(this.map, { animate: false }); this.onEdit?.(new Map(this.map)); };
    if (e.button === 2 || this.editTool === 'x') {
      if (p) { this.map.delete(sq); commit(); }
      return;
    }
    if (this.editTool && this.editTool !== 'x') {
      if (p === this.editTool) this.map.delete(sq);
      else this.map.set(sq, this.editTool);
      commit();
      return;
    }
    if (!p) { this.onSquareTap?.(sq); return; }
    this.startDrag(e, sq, (target, moved) => {
      if (!moved) { this.onSquareTap?.(sq); return; }
      this.map.delete(sq);
      if (target) this.map.set(target, p);
      commit();
    });
  }

  dragIn(e, piece) {
    this.startDrag(e, null, (target) => {
      if (!target) return;
      this.map.set(target, piece);
      this.setMap(this.map, { animate: false });
      this.onEdit?.(new Map(this.map));
    }, piece);
  }
}

export function miniBoard(fen, { orientation = 'white', marks = {}, size = 160 } = {}) {
  const map = placementToMap(fen);
  let s = `<svg viewBox="0 0 8 8" width="${size}" height="${size}" class="mini" role="img" aria-label="Board preview">`;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const f = orientation === 'white' ? x : 7 - x;
    const r = orientation === 'white' ? 7 - y : y;
    const sq = sqName(f, r);
    s += `<rect x="${x}" y="${y}" width="1" height="1" class="${(f + r) % 2 ? 'ml' : 'md'}${marks[sq] ? ' m-' + marks[sq] : ''}"/>`;
    const p = map.get(sq);
    if (p) s += `<image href="${pieceSrc(p, myLooks()[p === p.toUpperCase() ? 'w' : 'b'])}" x="${x}" y="${y}" width="1" height="1"/>`;
  }
  return s + '</svg>';
}
