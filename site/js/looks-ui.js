import { pieceSrc, lookPrefs, setLookPrefs, onLooks, PIECE_STYLES, WHITE_SWATCHES, BLACK_SWATCHES, fitSide } from './looks.js';
import { BOARDS, installBoards, boardById } from './boards.js';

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

  function render() {
    const p = lookPrefs();
    const look = (side) => ({ set: p.set, color: side === 'w' ? p.white : p.black });
    const pv = $('lookPreview');
    if (pv) {
      pv.innerHTML = [...'KQRBNP', ...'kqrbnp'].map((c, i) => `<i class="${(i + (i >= 6 ? 1 : 0)) % 2 ? 'd' : 'l'}" style="background-image:url('${pieceSrc(c, look(c === c.toUpperCase() ? 'w' : 'b'))}')"></i>`).join('');
    }
    const ps = $('pieceStyles');
    if (ps) {
      ps.innerHTML = PIECE_STYLES.map((s) => {
        const on = s.id === p.set;
        const w = { set: s.id, color: p.white }, b = { set: s.id, color: p.black };
        return `<button type="button" class="look-card" role="radio" aria-checked="${on}" data-set="${s.id}"><span class="pair"><i style="background-image:url('${pieceSrc('K', w)}')"></i><i style="background-image:url('${pieceSrc('n', b)}')"></i></span>${esc(s.name)}</button>`;
      }).join('');
    }
    const sug = $('lookSuggest');
    if (sug) {
      const s = PIECE_STYLES.find((x) => x.id === p.set);
      const has = s?.suggest && (fitSide(s.suggest.w, 'w') !== p.white || fitSide(s.suggest.b, 'b') !== p.black);
      sug.hidden = !has;
      if (has) sug.innerHTML = `<button type="button" class="linkish" id="lookUseSuggest">Use ${esc(s.name)}'s own colours</button>`;
    }
    for (const side of ['w', 'b']) {
      const el = $(side === 'w' ? 'whiteSwatches' : 'blackSwatches');
      if (!el) continue;
      const cur = side === 'w' ? p.white : p.black;
      const list = side === 'w' ? WHITE_SWATCHES : BLACK_SWATCHES;
      const known = list.some((c) => fitSide(c, side) === cur);
      el.innerHTML = list.map((c) => {
        const v = fitSide(c, side);
        return `<button type="button" class="swatch" role="radio" aria-checked="${v === cur}" aria-label="${v}" title="${v}" data-side="${side}" data-color="${v}" style="background:${v}"></button>`;
      }).join('') + `<label class="swatch custom" title="Pick any colour"${known ? '' : ` style="background:${cur};outline:3px solid var(--accent);outline-offset:2px"`}><input type="color" data-side="${side}" value="${cur}" aria-label="${side === 'w' ? 'White' : 'Black'} piece colour"></label>`;
    }
    const bs = $('boardStyles');
    if (bs) {
      bs.innerHTML = BOARDS.map((b) => `<button type="button" class="bswatch" role="radio" aria-checked="${b.id === p.board}" data-board="${b.id}"><span class="squares"><i class="chk"></i></span>${esc(b.name)}</button>`).join('');
    }
    const opp = $('oppLooks');
    if (opp) opp.checked = p.oppLooks;
  }

  const sec = $('lookSec');
  sec?.addEventListener('click', (e) => {
    const card = e.target.closest('.look-card');
    if (card) { setLookPrefs({ set: card.dataset.set }); $('lookNote').textContent = ''; return; }
    const sw = e.target.closest('.swatch[data-color]');
    if (sw) { setLookPrefs(sw.dataset.side === 'w' ? { white: sw.dataset.color } : { black: sw.dataset.color }); $('lookNote').textContent = ''; return; }
    const bw = e.target.closest('.bswatch');
    if (bw) { document.documentElement.dataset.board = bw.dataset.board; setLookPrefs({ board: bw.dataset.board }); return; }
    if (e.target.closest('#lookUseSuggest')) {
      const s = PIECE_STYLES.find((x) => x.id === lookPrefs().set);
      if (s?.suggest) setLookPrefs({ white: s.suggest.w, black: s.suggest.b });
    }
  });
  sec?.addEventListener('input', (e) => {
    const inp = e.target.closest('input[type=color]');
    if (!inp) return;
    const side = inp.dataset.side;
    const got = fitSide(inp.value, side);
    setLookPrefs(side === 'w' ? { white: got } : { black: got });
    sideNote(side, inp.value, got);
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
      const focus = document.activeElement;
      const key = focus?.dataset?.set || focus?.dataset?.board || focus?.dataset?.color;
      render();
      if (key && sec?.contains(focus) === false) {
        const again = sec.querySelector(`[data-set="${key}"],[data-board="${key}"],[data-color="${key}"]`);
        again?.focus({ preventScroll: true });
      }
    });
  });
  render();
}
