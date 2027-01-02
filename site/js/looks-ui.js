import { pieceSrc, lookPrefs, setLookPrefs, onLooks, PIECE_STYLES, WHITE_SWATCHES, BLACK_SWATCHES, fitSide } from './looks.js';
import { BOARDS, installBoards, boardById } from './boards.js';
import { makeColorPicker } from './color-picker.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function initLooks({ legacyBoard = null } = {}) {
  installBoards();
  const p0 = lookPrefs();
  const board = boardById(p0.board || legacyBoard || 'slate').id;
  if (board !== p0.board) setLookPrefs({ board });
  document.documentElement.dataset.board = board;

  const sideNote = (side, asked, got) => {
    const n = $('lookNote');
    if (!n) return;
    n.textContent = asked.toLowerCase() === got.toLowerCase() ? '' : side === 'w' ? 'Lightened a little so White pieces stay light.' : 'Darkened a little so Black pieces stay dark.';
  };

  const pickers = {};
  const previewSide = (side, color) => {
    const items = $('lookPreview')?.querySelectorAll('i');
    if (!items) return;
    const set = lookPrefs().set;
    [...'KQRBNP', ...'kqrbnp'].forEach((c, i) => {
      if ((c === c.toUpperCase() ? 'w' : 'b') === side && items[i]) items[i].style.backgroundImage = `url('${pieceSrc(c, { set, color })}')`;
    });
  };

  const same = (el, n) => el.children.length === n;

  function render() {
    const p = lookPrefs();
    const look = (side) => ({ set: p.set, color: side === 'w' ? p.white : p.black });
    const pv = $('lookPreview');
    if (pv) {
      const chars = [...'KQRBNP', ...'kqrbnp'];
      if (!same(pv, 12)) pv.innerHTML = chars.map((c, i) => `<i class="${(i + (i >= 6 ? 1 : 0)) % 2 ? 'd' : 'l'}"></i>`).join('');
      chars.forEach((c, i) => { pv.children[i].style.backgroundImage = `url('${pieceSrc(c, look(c === c.toUpperCase() ? 'w' : 'b'))}')`; });
    }
    const ps = $('pieceStyles');
    if (ps) {
      if (!same(ps, PIECE_STYLES.length)) {
        ps.innerHTML = PIECE_STYLES.map((s) => `<button type="button" class="look-card" role="radio" aria-checked="false" data-set="${s.id}"><span class="pair"><i></i><i></i></span>${esc(s.name)}</button>`).join('');
      }
      PIECE_STYLES.forEach((s, i) => {
        const card = ps.children[i];
        card.setAttribute('aria-checked', String(s.id === p.set));
        const [k, n] = card.querySelectorAll('.pair i');
        k.style.backgroundImage = `url('${pieceSrc('K', { set: s.id, color: p.white })}')`;
        n.style.backgroundImage = `url('${pieceSrc('n', { set: s.id, color: p.black })}')`;
      });
    }
    const sug = $('lookSuggest');
    if (sug) {
      const s = PIECE_STYLES.find((x) => x.id === p.set);
      const has = s?.suggest && (fitSide(s.suggest.w, 'w') !== p.white || fitSide(s.suggest.b, 'b') !== p.black);
      sug.hidden = !has;
      const html = has ? `<button type="button" class="linkish" id="lookUseSuggest">Use ${esc(s.name)}'s own colours</button>` : '';
      if (sug.innerHTML !== html) sug.innerHTML = html;
    }
    for (const side of ['w', 'b']) {
      const el = $(side === 'w' ? 'whiteSwatches' : 'blackSwatches');
      if (!el) continue;
      const cur = side === 'w' ? p.white : p.black;
      const list = (side === 'w' ? WHITE_SWATCHES : BLACK_SWATCHES).map((c) => fitSide(c, side));
      if (!same(el, list.length + 1)) {
        el.innerHTML = list.map((v) => `<button type="button" class="swatch" role="radio" aria-checked="false" aria-label="${v}" title="${v}" data-side="${side}" data-color="${v}" style="background:${v}"></button>`).join('')
          + `<button type="button" class="swatch custom" data-picker="${side}" aria-expanded="false" aria-controls="cp-${side}" aria-label="${side === 'w' ? 'White' : 'Black'} pieces: pick any colour" title="Pick any colour"><span hidden></span></button>`;
      }
      list.forEach((v, i) => el.children[i].setAttribute('aria-checked', String(v === cur)));
      const known = list.includes(cur);
      const custom = el.lastElementChild;
      custom.classList.toggle('on', !known);
      custom.setAttribute('aria-expanded', String(!!pickers[side]?.isOpen()));
      const dot = custom.firstElementChild;
      dot.hidden = known;
      if (!known) dot.style.background = cur;
    }
    const bs = $('boardStyles');
    if (bs) {
      if (!same(bs, BOARDS.length)) bs.innerHTML = BOARDS.map((b) => `<button type="button" class="bswatch" role="radio" aria-checked="false" data-board="${b.id}"><span class="squares"><i class="chk"></i></span>${esc(b.name)}</button>`).join('');
      BOARDS.forEach((b, i) => bs.children[i].setAttribute('aria-checked', String(b.id === p.board)));
    }
    const opp = $('oppLooks');
    if (opp) opp.checked = p.oppLooks;
  }

  const sec = $('lookSec');
  sec?.addEventListener('click', (e) => {
    const card = e.target.closest('.look-card');
    if (card) { setLookPrefs({ set: card.dataset.set }); $('lookNote').textContent = ''; return; }
    const pk = e.target.closest('[data-picker]');
    if (pk) {
      const side = pk.dataset.picker;
      const other = pickers[side === 'w' ? 'b' : 'w'];
      if (pickers[side]?.isOpen()) pickers[side].close();
      else { other?.close(); $('lookNote').textContent = ''; pickers[side]?.open(); }
      render();
      return;
    }
    const sw = e.target.closest('.swatch[data-color]');
    if (sw) { setLookPrefs(sw.dataset.side === 'w' ? { white: sw.dataset.color } : { black: sw.dataset.color }); $('lookNote').textContent = ''; return; }
    const bw = e.target.closest('.bswatch');
    if (bw) { document.documentElement.dataset.board = bw.dataset.board; setLookPrefs({ board: bw.dataset.board }); return; }
    if (e.target.closest('#lookUseSuggest')) {
      const s = PIECE_STYLES.find((x) => x.id === lookPrefs().set);
      if (s?.suggest) setLookPrefs({ white: s.suggest.w, black: s.suggest.b });
    }
  });
  sec?.addEventListener('change', (e) => {
    if (e.target.id === 'oppLooks') setLookPrefs({ oppLooks: e.target.checked });
  });
  sec?.addEventListener('keydown', (e) => {
    const group = e.target.closest('[role=radiogroup]');
    if (!group || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const items = [...group.querySelectorAll('[role=radio]')];
    const i = items.indexOf(e.target.closest('[role=radio]'));
    if (i < 0) return;
    e.preventDefault();
    const next = items[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
    next.focus();
    next.click();
  });

  let pending = false;
  onLooks(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      render();
      pickers.w?.sync();
      pickers.b?.sync();
    });
  });
  render();
  for (const side of ['w', 'b']) {
    const list = $(side === 'w' ? 'whiteSwatches' : 'blackSwatches');
    if (!list) continue;
    pickers[side] = makeColorPicker({
      side,
      label: side === 'w' ? 'White pieces' : 'Black pieces',
      get: () => (side === 'w' ? lookPrefs().white : lookPrefs().black),
      set: (color) => { setLookPrefs(side === 'w' ? { white: color } : { black: color }); $('lookNote').textContent = ''; },
      preview: (color) => previewSide(side, color),
      note: (asked, got) => sideNote(side, asked, got),
      onClose: (focusBack) => {
        render();
        if (focusBack) sec?.querySelector(`[data-picker="${side}"]`)?.focus({ preventScroll: true });
      },
    });
    list.after(pickers[side].el);
  }
  sec?.closest('dialog')?.addEventListener('close', () => { pickers.w?.close(); pickers.b?.close(); });
}
