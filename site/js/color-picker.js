import { toOklch, fromOklch, fitSide, SIDE_L, maxChroma, oklchBytes } from './looks.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
const HUE_WORDS = [[12, 'pink'], [45, 'red'], [80, 'orange'], [120, 'yellow'], [170, 'green'], [220, 'teal'], [275, 'blue'], [310, 'violet'], [345, 'purple'], [361, 'pink']];
const hueWord = (h) => HUE_WORDS.find(([to]) => h < to)[1];
const PW = 72, PH = 44, HW = 180;

export function makeColorPicker({ side, label, get, set, preview, note, onClose }) {
  const [lo, hi] = SIDE_L[side];
  const bandL = side === 'w' ? 0.82 : 0.34;
  const el = document.createElement('div');
  el.className = 'cp';
  el.id = `cp-${side}`;
  el.hidden = true;
  el.innerHTML = `<div class="cp-pad" role="slider" tabindex="0" aria-label="${label}: how light and how vivid" aria-valuemin="0" aria-valuemax="100"><canvas width="${PW}" height="${PH}"></canvas><span class="cp-thumb"></span></div>`
    + `<div class="cp-hue" role="slider" tabindex="0" aria-label="${label}: hue" aria-valuemin="0" aria-valuemax="359"><canvas width="${HW}" height="1"></canvas><span class="cp-thumb"></span></div>`
    + `<div class="cp-row"><span class="cp-now" aria-hidden="true"></span><label class="cp-hexl">Hex <input class="cp-hex" type="text" maxlength="7" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="${label} as a hex colour"></label><button type="button" class="btn cp-done">Done</button></div>`;
  const pad = el.querySelector('.cp-pad'), hue = el.querySelector('.cp-hue');
  const padThumb = pad.querySelector('.cp-thumb'), hueThumb = hue.querySelector('.cp-thumb');
  const now = el.querySelector('.cp-now'), hex = el.querySelector('.cp-hex');
  const st = { h: 60, l: (lo + hi) / 2, s: 0.5, hex: '', drawn: null, hueDrawn: false };
  let timer = 0, lastSet = 0, pending = null, typing = false, dragging = false;

  const colour = () => fitSide(fromOklch(st.l, st.s * maxChroma(st.l, st.h), st.h), side);
  const bandRgb = (h) => oklchBytes(bandL, maxChroma(bandL, h) * 0.92, h);

  function load(value) {
    const v = fitSide(value, side);
    const o = toOklch(v);
    st.l = clamp(o.l, lo, hi);
    if (o.c > 0.006) st.h = o.h;
    const mc = maxChroma(st.l, st.h);
    st.s = mc > 1e-4 ? clamp(o.c / mc, 0, 1) : 0;
    st.hex = v;
  }

  function drawPad() {
    if (st.drawn === st.h) return;
    st.drawn = st.h;
    const ctx = pad.querySelector('canvas').getContext('2d');
    const img = ctx.createImageData(PW, PH);
    for (let y = 0; y < PH; y++) {
      const l = hi - (y / (PH - 1)) * (hi - lo);
      const mc = maxChroma(l, st.h);
      for (let x = 0; x < PW; x++) {
        const [r, g, b] = oklchBytes(l, (x / (PW - 1)) * mc, st.h);
        img.data.set([r, g, b, 255], (y * PW + x) * 4);
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function drawHue() {
    if (st.hueDrawn) return;
    st.hueDrawn = true;
    const ctx = hue.querySelector('canvas').getContext('2d');
    const img = ctx.createImageData(HW, 1);
    for (let x = 0; x < HW; x++) img.data.set([...bandRgb((x / (HW - 1)) * 360), 255], x * 4);
    ctx.putImageData(img, 0, 0);
  }

  function show(recompute = true) {
    if (recompute) st.hex = colour();
    drawPad();
    padThumb.style.left = `${st.s * 100}%`;
    padThumb.style.top = `${((hi - st.l) / (hi - lo)) * 100}%`;
    padThumb.style.background = st.hex;
    hueThumb.style.left = `${(st.h / 360) * 100}%`;
    hueThumb.style.background = `rgb(${bandRgb(st.h).join(',')})`;
    now.style.background = st.hex;
    if (!typing) hex.value = st.hex;
    const light = Math.round(((st.l - lo) / (hi - lo)) * 100), vivid = Math.round(st.s * 100);
    const word = vivid < 4 ? (side === 'w' ? 'white or grey' : 'black or grey') : hueWord(st.h);
    pad.setAttribute('aria-valuenow', String(light));
    pad.setAttribute('aria-valuetext', `${word}, ${light}% light, ${vivid}% vivid, ${st.hex}`);
    hue.setAttribute('aria-valuenow', String(Math.round(st.h)));
    hue.setAttribute('aria-valuetext', `${hueWord(st.h)}, ${Math.round(st.h)} degrees`);
  }

  function flush() {
    clearTimeout(timer);
    timer = 0;
    if (pending == null) return;
    const v = pending;
    pending = null;
    lastSet = performance.now();
    set(v);
  }

  function changed(final = false, recompute = true) {
    show(recompute);
    preview?.(st.hex);
    pending = st.hex;
    if (final) { flush(); return; }
    if (!timer) timer = setTimeout(flush, Math.max(0, 140 - (performance.now() - lastSet)));
  }

  function drag(target, move) {
    target.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      target.focus({ preventScroll: true });
      try { target.setPointerCapture(e.pointerId); } catch {}
      dragging = true;
      move(e);
      changed();
      let raf = 0, latest = null;
      const onMove = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        latest = ev;
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; move(latest); changed(); });
      };
      const onUp = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        cancelAnimationFrame(raf);
        target.removeEventListener('pointermove', onMove);
        target.removeEventListener('pointerup', onUp);
        target.removeEventListener('pointercancel', onUp);
        if (ev.type === 'pointerup') move(ev);
        dragging = false;
        changed(true);
      };
      target.addEventListener('pointermove', onMove);
      target.addEventListener('pointerup', onUp);
      target.addEventListener('pointercancel', onUp);
    });
  }

  drag(pad, (e) => {
    const r = pad.getBoundingClientRect();
    st.s = clamp((e.clientX - r.left) / r.width, 0, 1);
    st.l = hi - clamp((e.clientY - r.top) / r.height, 0, 1) * (hi - lo);
  });
  drag(hue, (e) => {
    const r = hue.getBoundingClientRect();
    st.h = clamp((e.clientX - r.left) / r.width, 0, 1) * 359.9;
  });

  pad.addEventListener('keydown', (e) => {
    const big = e.shiftKey ? 5 : 1;
    const step = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02] }[e.key];
    if (step) {
      st.s = clamp(st.s + step[0] * big, 0, 1);
      st.l = clamp(st.l + step[1] * big * (hi - lo), lo, hi);
    } else if (e.key === 'Home') st.s = 0;
    else if (e.key === 'End') st.s = 1;
    else if (e.key === 'PageUp') st.l = hi;
    else if (e.key === 'PageDown') st.l = lo;
    else return;
    e.preventDefault();
    changed();
  });
  hue.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (d) st.h = (st.h + d * (e.shiftKey ? 15 : 3) + 360) % 360;
    else if (e.key === 'Home') st.h = 0;
    else if (e.key === 'End') st.h = 359.9;
    else return;
    e.preventDefault();
    changed();
  });

  const asHex = (v) => {
    let h = v.replace('#', '').toLowerCase();
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    return '#' + h;
  };
  hex.addEventListener('focus', () => { typing = true; });
  hex.addEventListener('input', () => {
    const v = hex.value.trim();
    if (!HEX.test(v) || v.replace('#', '').length !== 6) return;
    load(asHex(v));
    changed(true, false);
  });
  const settle = () => {
    if (!typing) return;
    typing = false;
    const v = hex.value.trim();
    if (HEX.test(v)) {
      const asked = asHex(v);
      load(asked);
      changed(true, false);
      note?.(asked, st.hex);
    }
    hex.value = st.hex;
  };
  hex.addEventListener('blur', settle);
  hex.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    settle();
    typing = true;
  });

  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    api.close(true);
  });
  el.querySelector('.cp-done').addEventListener('click', () => api.close(true));

  const api = {
    el,
    isOpen: () => !el.hidden,
    open() {
      load(get());
      el.hidden = false;
      drawHue();
      show(false);
      pad.focus({ preventScroll: true });
    },
    close(focusBack = false) {
      if (el.hidden) return;
      if (typing) settle();
      flush();
      el.hidden = true;
      onClose?.(focusBack);
    },
    sync() {
      if (el.hidden || typing || dragging || pending != null) return;
      const v = get();
      if (v === st.hex) return;
      load(v);
      show(false);
    },
  };
  return api;
}
