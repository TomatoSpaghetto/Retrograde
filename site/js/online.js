import { DEFAULT_RELAYS, cleanRelayList, makeKeys, makeEvent, makePool, makeSealer, randomHex } from './relays.js';
import { TIME_CONTROLS, parseTc, tcLabel } from './match.js';

const TAG = 'retrograde-v1';
const K_SEEK = 25061;
const K_DM = 25062;
const SEEK_EVERY = 6000;
const SEEN_FOR = 16000;
const LOST_AFTER = 20000;
const GONE_AFTER = 60000;
const FREE_LAG = 1000;
const LIVE_KEY = 'retrograde.online.live2';
const TAB_KEY = 'retrograde.online.tab';
const tabId = (() => {
  try {
    let id = sessionStorage.getItem(TAB_KEY);
    if (!id) { id = Math.random().toString(36).slice(2, 10); sessionStorage.setItem(TAB_KEY, id); }
    return id;
  } catch { return Math.random().toString(36).slice(2, 10); }
})();
const readLive = () => {
  try {
    const all = JSON.parse(localStorage.getItem(LIVE_KEY) || '{}');
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch { return {}; }
};
const writeLive = (all) => { try { localStorage.setItem(LIVE_KEY, JSON.stringify(all)); } catch {} };
const PREF_KEY = 'retrograde.online.v1';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const ONLINE_TCS = TIME_CONTROLS.filter((t) => t.id);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const cleanName = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
const other = (c) => (c === 'w' ? 'b' : 'w');
const tcOk = (id) => id === 'any' || ONLINE_TCS.some((t) => t.id === id);
const fits = (a, b) => a === 'any' || b === 'any' || a === b;
const resolveTc = (a, b) => (a !== 'any' ? a : b !== 'any' ? b : '300+0');
const randomName = () => `Player ${1000 + Math.floor(Math.random() * 9000)}`;
const nextId = (id) => [...id].map((c, i) => ((parseInt(c, 16) + 7 * i + 3) % 16).toString(16)).join('');
const moverAt = (i) => (i % 2 === 0 ? 'w' : 'b');
const lagQuota = (tc) => Math.max(3000, Math.min(20000, (parseTc(tc)?.base || 0) / 10));
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const moveList = (s) => {
  const ms = String(s || '').split(' ').filter(Boolean);
  return ms.length <= 700 && ms.every((u) => UCI.test(u)) ? ms : null;
};

function readPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    return { name: cleanName(p.name) || randomName(), tc: tcOk(p.tc) ? p.tc : '300+0', relays: Array.isArray(p.relays) ? cleanRelayList(p.relays.join(' ')) : null };
  } catch {
    return { name: randomName(), tc: '300+0', relays: null };
  }
}

export function makeOnline(ctx) {
  const { W, S, $, match } = ctx;
  const P = readPrefs();
  const O = {
    keys: null, pool: null, sealer: null, phase: 'idle', seek: null, seekers: new Map(), tried: new Map(), offer: null, game: null, recent: new Map(),
    relay: { open: 0, total: 0 }, seekTimer: 0, tickTimer: 0, gameTimer: 0, pingTimer: 0, sendTimer: 0,
  };
  const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(P)); } catch {} };
  const ready = () => ['key_public', 'key_sign', 'key_verify', 'key_shared'].every((k) => typeof W[k] === 'function');
  const relayUrls = () => (P.relays?.length ? P.relays : DEFAULT_RELAYS);
  const myLooks = () => ({ w: ctx.myLook('w'), b: ctx.myLook('b') });
  const strangers = { n: 0, t: 0 };
  const strangerOk = () => {
    const now = Date.now();
    if (now - strangers.t > 10000) { strangers.t = now; strangers.n = 0; }
    return ++strangers.n <= 40;
  };

  function ensurePool(keys = null) {
    if (O.pool && (!keys || keys.pk === O.keys.pk)) return;
    O.pool?.close();
    O.keys = keys || makeKeys(W);
    O.sealer = makeSealer(W, O.keys);
    O.pool = makePool({
      W, urls: relayUrls(), onEvent,
      onStatus: (st) => { O.relay = st; renderLobby(); },
    });
    O.pool.subscribe('dm', [{ kinds: [K_DM], '#p': [O.keys.pk], since: Math.floor(Date.now() / 1000) - 30 }]);
  }

  async function publish(kind, tags, content) {
    if (!O.pool) return 0;
    const ev = await makeEvent(W, O.keys, kind, tags, content);
    return O.pool.publish(ev);
  }

  async function direct(pk, obj) {
    if (!O.sealer) return;
    const content = await O.sealer.seal(pk, obj);
    await publish(K_DM, [['p', pk]], content);
  }

  function startSeeking() {
    if (O.phase === 'playing') return;
    if (!ready()) { renderLobby(); return; }
    ensurePool();
    O.phase = 'seeking';
    O.seek = { id: randomHex(6), since: Date.now() };
    O.seekers.clear();
    O.tried.clear();
    O.offer = null;
    O.pool.subscribe('lobby', [{ kinds: [K_SEEK], '#t': [TAG], since: Math.floor(Date.now() / 1000) - 20 }]);
    const announce = () => {
      if (!O.seek) return;
      O.seek.said = Date.now();
      publish(K_SEEK, [['t', TAG]], JSON.stringify({ v: 1, n: P.name, tc: P.tc, l: myLooks(), id: O.seek.id })).catch(() => {});
    };
    O.announce = announce;
    announce();
    clearInterval(O.seekTimer);
    clearInterval(O.tickTimer);
    O.seekTimer = setInterval(announce, SEEK_EVERY);
    O.tickTimer = setInterval(() => { pairTick(); renderLobby(); }, 1000);
    renderLobby();
  }

  function stopSeeking({ keepPool = true } = {}) {
    clearInterval(O.seekTimer);
    clearInterval(O.tickTimer);
    O.pool?.unsubscribe('lobby');
    O.seek = null;
    O.offer = null;
    if (O.phase === 'seeking') O.phase = 'idle';
    if (!keepPool && !O.game) { O.pool?.close(); O.pool = null; }
    renderLobby();
  }

  function pairTick() {
    if (O.phase !== 'seeking') return;
    const now = Date.now();
    if (O.offer && now - O.offer.at > 9000) { O.tried.set(O.offer.to, now); O.offer = null; }
    if (O.offer) {
      if (now - O.offer.sent > 2200) { O.offer.sent = now; direct(O.offer.to, O.offer.msg).catch(() => {}); }
      return;
    }
    for (const [pk, s] of O.seekers) if (now - s.at > SEEN_FOR) O.seekers.delete(pk);
    const cands = [...O.seekers.entries()].filter(([pk, s]) => fits(P.tc, s.tc) && !((O.tried.get(pk) || 0) > now - 10000)).sort((a, b) => a[1].first - b[1].first);
    for (const [pk, s] of cands) {
      if (O.keys.pk < pk || now - s.first > 8000) { sendOffer(pk, s); return; }
    }
  }

  function sendOffer(pk, s) {
    const mine = crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? 'w' : 'b';
    const tc = resolveTc(P.tc, s.tc);
    const game = randomHex(8);
    const msg = { t: 'offer', game, c: other(mine), tc, n: P.name, l: myLooks(), s: s.id };
    O.offer = { to: pk, game, color: mine, tc, at: Date.now(), sent: Date.now(), msg, opp: { pk, name: s.name, looks: s.looks } };
    O.recent.set(game, O.offer);
    for (const [k, o] of O.recent) if (Date.now() - o.at > 30000) O.recent.delete(k);
    direct(pk, msg).catch(() => {});
  }

  async function onEvent(ev, sub) {
    if (ev.pubkey === O.keys?.pk) return;
    if (ev.kind === K_SEEK && sub === 'lobby') {
      let c;
      try { c = JSON.parse(ev.content); } catch { return; }
      if (!c || c.v !== 1 || !tcOk(c.tc) || typeof c.id !== 'string') return;
      const prev = O.seekers.get(ev.pubkey);
      if (O.seekers.size > 300 && !prev) return;
      const id = c.id.slice(0, 16);
      O.seekers.set(ev.pubkey, { name: cleanName(c.n) || 'Player', tc: c.tc, looks: c.l, id, at: Date.now(), first: prev?.id === id ? prev.first : Date.now() });
      if (prev?.id !== id && O.phase === 'seeking' && Date.now() - (O.seek?.said || 0) > 1500) O.announce?.();
      pairTick();
      return;
    }
    if (ev.kind !== K_DM || ev.content.length > 12000) return;
    const from = ev.pubkey;
    const known = (O.game && from === O.game.opp.pk) || (O.offer && from === O.offer.to);
    if (!known && !strangerOk()) return;
    const msg = await O.sealer?.open(from, ev.content);
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    if (msg.t === 'offer') return onOffer(from, msg);
    if (msg.t === 'accept') return onAccept(from, msg);
    if (msg.t === 'busy') { if (O.offer?.to === from && msg.game === O.offer.game) { O.tried.set(from, Date.now()); O.offer = null; } return; }
    let g = O.game;
    if (g && from === g.opp.pk && g.rematch.me && !g.gone && match.state?.over && msg.g === nextId(g.id)) { startRematch(); g = O.game; }
    if (!g || from !== g.opp.pk || msg.g !== g.id) {
      if (msg.t === 'bye' && O.offer?.to === from) O.offer = null;
      return;
    }
    g.lastSeen = Date.now();
    g.heard = true;
    if (g.lost) { g.lost = false; if (!match.state?.over) ctx.toast(`${g.opp.name} is back.`); }
    if (g.away) { g.away = false; match.render(); }
    if (msg.t === 'ack') { g.out.delete(msg.a); return; }
    if (Number.isInteger(msg.q)) {
      direct(from, { t: 'ack', g: g.id, a: msg.q }).catch(() => {});
      if (g.seenQ.has(msg.q)) return;
      g.seenQ.add(msg.q);
    }
    onGame(msg);
    persist();
  }

  function onOffer(from, msg) {
    const busy = () => direct(from, { t: 'busy', game: String(msg.game || '').slice(0, 20) }).catch(() => {});
    if (O.game && O.game.id === msg.game && O.game.opp.pk === from) {
      if (O.game.accept) direct(from, O.game.accept).catch(() => {});
      return;
    }
    if (O.phase !== 'seeking') return busy();
    if (typeof msg.game !== 'string' || !/^[0-9a-f]{16}$/.test(msg.game) || (msg.c !== 'w' && msg.c !== 'b') || !tcOk(msg.tc) || msg.tc === 'any' || !fits(P.tc, msg.tc)) return busy();
    if (O.offer) {
      if (O.offer.to !== from) return busy();
      if (!(from < O.keys.pk)) return;
    }
    const opp = { pk: from, name: cleanName(msg.n) || 'Opponent', looks: msg.l };
    const accept = { t: 'accept', game: msg.game, n: P.name, l: myLooks() };
    direct(from, accept).catch(() => {});
    startGame(opp, msg.game, msg.c, msg.tc, { accept });
  }

  function onAccept(from, msg) {
    if (O.game && O.game.opp.pk === from && msg.game === O.game.id) return;
    const late = O.recent.get(msg.game);
    const o = O.offer?.game === msg.game ? O.offer : late && late.to === from && Date.now() - late.at < 30000 && !O.offer ? late : null;
    if (!o || o.to !== from || msg.game !== o.game || O.phase !== 'seeking') {
      if (typeof msg.game === 'string') direct(from, { t: 'bye', g: msg.game }).catch(() => {});
      return;
    }
    const opp = { pk: from, name: cleanName(msg.n) || o.opp.name || 'Opponent', looks: msg.l ?? o.opp.looks };
    startGame(opp, o.game, o.color, o.tc);
  }

  function lookForBoard() {
    const g = O.game;
    if (!g) return null;
    const mine = ctx.myLook(g.color);
    const theirs = ctx.lookPrefs().oppLooks ? ctx.cleanLook(g.opp.looks?.[other(g.color)], other(g.color)) : ctx.myLook(other(g.color));
    return g.color === 'w' ? { w: mine, b: theirs } : { w: theirs, b: mine };
  }

  const NET = {
    grace: 10000,
    send: (m) => sendGame(m),
    rematch: () => rematch(),
    leave: () => leave(),
    away: () => !!O.game?.away && !O.game.gone,
    claim: (kind) => claim(kind),
    wait: () => { const g = O.game; if (g) { g.away = false; g.lastSeen = Date.now() - LOST_AFTER; } match.render(); },
    canRematch: () => !!O.game && !O.game.gone && !O.game.rematch.me,
    rematchLabel: () => (O.game?.gone ? 'Opponent left' : O.game?.rematch.me ? 'Rematch asked…' : O.game?.rematch.them ? 'Accept rematch' : 'Rematch'),
  };

  function startGame(opp, id, color, tc, { moves = [], clocks = null, resume = null, accept = null } = {}) {
    stopSeeking();
    O.phase = 'playing';
    const keep = resume || {};
    O.game = {
      id, opp, color, tc, q: keep.q || 0, out: new Map(), seenQ: new Set(keep.seen || []), lastSeen: Date.now(), lost: false, gone: false,
      rematch: { me: false, them: false }, started: keep.started || Date.now(), e: keep.e || 0, tb: keep.tb || null, quota: keep.quota ?? lagQuota(tc),
      heard: !accept, accept, acceptAt: Date.now(), syncAt: 0,
    };
    const names = color === 'w' ? { w: P.name, b: opp.name } : { w: opp.name, b: P.name };
    const ok = match.start({ kind: 'online', tc: parseTc(tc), me: color, names, net: NET, start: START, moves: ctx.replayMoves(START, moves) });
    if (!ok) { O.game = null; O.phase = 'idle'; renderLobby(); return; }
    if (clocks && match.state?.tc) {
      const M = match.state;
      M.clock.w = clocks.w; M.clock.b = clocks.b; M.clock.run = clocks.run; M.clock.t0 = performance.now() - Math.max(0, Date.now() - (clocks.at || Date.now()));
    }
    ctx.board.setLooks(lookForBoard());
    ctx.showPlay?.();
    clearInterval(O.gameTimer);
    clearInterval(O.pingTimer);
    clearInterval(O.sendTimer);
    O.gameTimer = setInterval(gameTick, 1000);
    O.sendTimer = setInterval(resend, 250);
    const ping = () => { if (O.game) direct(O.game.opp.pk, { t: 'ping', g: O.game.id }).catch(() => {}); };
    O.pingTimer = setInterval(ping, 5000);
    ping();
    if (resume) sendGame({ t: 'sync' });
    else ctx.toast(`Playing ${opp.name}. You're ${color === 'w' ? 'White' : 'Black'}.`);
    persist();
    renderLobby();
  }

  function sendGame(m, reliable = true) {
    const g = O.game;
    if (!g) return;
    if (m.t === 'takeback') g.tb = { ply: m.ply, to: m.to };
    if (m.t === 'yes' && m.of === 'takeback') g.e++;
    const msg = { ...m, g: g.id, e: g.e };
    if (reliable) {
      msg.q = ++g.q;
      g.out.set(msg.q, { msg, tries: 0, next: Date.now() + 1500 });
    }
    direct(g.opp.pk, msg).catch(() => {});
    persist();
  }

  function resend() {
    const g = O.game;
    if (!g) return;
    const now = Date.now();
    for (const [q, o] of g.out) {
      if (now < o.next) continue;
      if (++o.tries > 40) { g.out.delete(q); continue; }
      o.next = now + Math.min(8000, 1500 * 1.4 ** o.tries);
      direct(g.opp.pk, o.msg).catch(() => {});
    }
  }

  function gameTick() {
    const g = O.game;
    if (!g) return;
    const now = Date.now();
    if (!g.heard && g.accept && now - g.started < 20000 && now - g.acceptAt >= 2000) {
      g.acceptAt = now;
      direct(g.opp.pk, g.accept).catch(() => {});
    }
    const M = match.state;
    if (!M || g.gone) return;
    const quiet = now - g.lastSeen;
    if (M.over) {
      if (quiet > GONE_AFTER) { g.gone = true; match.render(); }
      return;
    }
    if (!g.heard && now - g.started > 20000 && !S.game?.moves.length) {
      ctx.toast(`${g.opp.name} didn't answer. Still looking…`);
      leave();
      return;
    }
    if (quiet > GONE_AFTER) {
      if (!g.away) { g.away = true; match.render(); }
    } else if (quiet > LOST_AFTER && !g.lost) {
      g.lost = true;
      ctx.toast(`${g.opp.name}'s connection dropped. Waiting for them to come back…`);
    }
    renderLobby();
  }

  function ucis() { return (S.game?.moves || []).map((m) => m.u); }

  function localMove(u, mover) {
    const g = O.game;
    if (!g || mover !== g.color) return;
    const M = match.state;
    sendGame({ t: 'move', n: S.game.moves.length, u, ms: ucis().join(' '), clk: M?.tc ? Math.round(match.remaining(g.color)) : null });
  }

  function askSync() {
    const g = O.game;
    if (!g || Date.now() - g.syncAt < 3000) return;
    g.syncAt = Date.now();
    sendGame({ t: 'sync' });
  }

  function adopt(msg) {
    const g = O.game;
    const M = match.state;
    if (!g || !M) return;
    if (msg.e !== g.e) { if (msg.e > g.e) askSync(); return; }
    const theirs = moveList(msg.ms);
    if (!theirs) return;
    const mine = ucis();
    const prefix = (n) => { for (let i = 0; i < n; i++) if (theirs[i] !== mine[i]) return false; return true; };
    if (theirs.length === mine.length + 1 && prefix(mine.length)) {
      if (M.over) return;
      const opp = other(g.color);
      const prev = M.tc ? M.clock[opp] : 0;
      if (!ctx.applyRemote(theirs[theirs.length - 1], opp)) return;
      g.tb = null;
      if (M.tc && Number.isFinite(msg.clk)) {
        const est = M.clock[opp];
        const comp = Math.min(Math.max(0, msg.clk - est), FREE_LAG + g.quota);
        g.quota = Math.min(lagQuota(g.tc), g.quota - Math.max(0, comp - FREE_LAG) + 500);
        M.clock[opp] = Math.max(0, Math.min(msg.clk, est + comp, prev + M.tc.inc));
        match.render();
      }
      return;
    }
    if (msg.t === 'state' && theirs.length + 1 === mine.length && prefix(theirs.length) && moverAt(theirs.length) === g.color && !M.over) {
      sendGame({ t: 'move', n: mine.length, u: mine[mine.length - 1], ms: mine.join(' '), clk: M.tc ? Math.round(match.remaining(g.color)) : null });
    }
  }

  function takenBack(msg) {
    const g = O.game;
    const M = match.state;
    const tb = g.tb;
    if (!tb || M.over || msg.ply !== tb.ply || msg.to !== tb.to || msg.e !== g.e + 1) return;
    const theirs = moveList(msg.ms);
    const mine = ucis();
    if (!theirs || theirs.length !== tb.to || theirs.length > mine.length || theirs.some((u, i) => u !== mine[i])) return;
    g.e = msg.e;
    g.tb = null;
    if (M.sent?.type === 'takeback') M.sent = null;
    match.doTakeback(mine.length - theirs.length);
    ctx.toast(`${g.opp.name} agreed to the takeback.`);
    match.render();
  }

  function endedThere(r) {
    const g = O.game;
    const opp = g.opp.name;
    if (r === '1/2-1/2') match.finish(r, `The game ended in a draw while you were away.`);
    else if (r === '1-0' || r === '0-1') match.finish(r, (r === '1-0') === (g.color === 'w') ? `${opp} says you won while you were away.` : `${opp} won while you were away.`);
    else match.finish('*', `${opp} ended the game while you were away.`);
  }

  function drawStillOpen(ply) {
    const n = S.game.moves.length;
    if (!Number.isInteger(ply) || ply < 0 || ply > n) return false;
    for (let i = ply; i < n; i++) if (moverAt(i) === O.game.color) return false;
    return true;
  }

  function onGame(msg) {
    const g = O.game;
    const M = match.state;
    if (!M) return;
    if (msg.t === 'ping') { direct(g.opp.pk, { t: 'pong', g: g.id }).catch(() => {}); return; }
    if (msg.t === 'pong') return;
    if (msg.t === 'claim') {
      if (M.over || !['1-0', '0-1', '1/2-1/2'].includes(msg.r)) return;
      match.finish(msg.r, msg.r === '1/2-1/2' ? `${g.opp.name} called it a draw while you were away.` : `${g.opp.name} claimed the win while you were away.`);
      return;
    }
    if (msg.t === 'move') { adopt(msg); return; }
    if (msg.t === 'sync') { sendGame({ t: 'state', ms: ucis().join(' '), over: M.over ? { r: M.over.result } : null }); return; }
    if (msg.t === 'state') {
      if (msg.over && !M.over && msg.e === g.e && ['1-0', '0-1', '1/2-1/2', '*'].includes(msg.over.r)) { endedThere(msg.over.r); return; }
      adopt(msg);
      return;
    }
    if (msg.t === 'flag') {
      if (M.over) return;
      if (msg.who === other(g.color)) match.flag(msg.who, { quiet: true });
      else if (msg.who === g.color && match.remaining(g.color) < 1500) match.flag(g.color, { quiet: true });
      return;
    }
    if (msg.t === 'rematch') {
      g.rematch.them = true;
      if (g.rematch.me && M.over) startRematch();
      else { ctx.toast(`${g.opp.name} wants a rematch.`); match.render(); }
      return;
    }
    if (msg.t === 'bye') {
      g.gone = true;
      if (!M.over) {
        const n = S.game?.moves.length || 0;
        if (n === 0 && Date.now() - g.started < 20000) { ctx.toast(`${g.opp.name} had already gone. Still looking…`); leave(); return; }
        if (n < 2) match.finish('*', `${g.opp.name} left. Game aborted.`);
        else match.finish(g.color === 'w' ? '1-0' : '0-1', `${g.opp.name} left the game. You win.`);
      } else match.render();
      return;
    }
    if (msg.t === 'yes' && msg.of === 'takeback') { takenBack(msg); return; }
    if (msg.t === 'no' && msg.of === 'takeback' && g.tb?.ply === msg.ply) g.tb = null;
    if (msg.t === 'takeback' && msg.ply !== S.game.moves.length) { sendGame({ t: 'no', of: 'takeback', ply: msg.ply }); return; }
    if (msg.t === 'draw' && !drawStillOpen(msg.ply)) { sendGame({ t: 'no', of: 'draw', ply: msg.ply }); return; }
    if (match.remote(msg) === false) sendGame({ t: 'no', of: msg.t, ply: msg.ply });
  }

  function claim(kind) {
    const g = O.game;
    const M = match.state;
    if (!g || !M || M.over || !g.away) return;
    const r = kind === 'draw' ? '1/2-1/2' : g.color === 'w' ? '1-0' : '0-1';
    sendGame({ t: 'claim', r });
    match.finish(r, kind === 'draw' ? `Drawn: ${g.opp.name} left the game.` : `${g.opp.name} left the game. You win.`);
  }

  function wake() {
    const g = O.game;
    O.pool?.wake?.();
    if (g && !match.state?.over && Date.now() - (g.woke || 0) > 3000) { g.woke = Date.now(); sendGame({ t: 'sync' }); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  window.addEventListener('online', wake);

  function rematch() {
    const g = O.game;
    if (!g || g.gone || !match.state?.over) return;
    g.rematch.me = true;
    sendGame({ t: 'rematch' });
    if (g.rematch.them) startRematch();
    else match.render();
  }

  function startRematch() {
    const g = O.game;
    if (!g) return;
    startGame(g.opp, nextId(g.id), other(g.color), g.tc);
  }

  function leave({ seek = true } = {}) {
    const g = O.game;
    if (g && !g.gone) direct(g.opp.pk, { t: 'bye', g: g.id }).catch(() => {});
    clearInterval(O.gameTimer);
    clearInterval(O.pingTimer);
    clearInterval(O.sendTimer);
    O.game = null;
    O.phase = 'idle';
    dropLive(tabId);
    match.end();
    ctx.resetBoard?.();
    ctx.board.setLooks(null);
    ctx.render();
    if (seek) startSeeking(); else renderLobby();
  }

  function onMatchOver() {
    persist();
    renderLobby();
  }

  function dropLive(id) {
    const all = readLive();
    if (id in all) { delete all[id]; writeLive(all); }
  }

  function persist() {
    const g = O.game;
    const M = match.state;
    if (!g || !M) return;
    const all = readLive();
    for (const [k, r] of Object.entries(all)) if (!r || Date.now() - r.at > GONE_AFTER * 3) delete all[k];
    all[tabId] = {
      v: 1, sk: O.keys.sk, id: g.id, opp: g.opp, color: g.color, tc: g.tc, q: g.q, seen: [...g.seenQ].slice(-300), started: g.started, e: g.e, tb: g.tb, quota: g.quota,
      ms: ucis(), clocks: M.tc ? { w: match.remaining('w'), b: match.remaining('b'), run: M.clock.run, at: Date.now() } : null,
      over: M.over ? M.over.text : null, at: Date.now(), name: P.name,
    };
    writeLive(all);
  }

  function savedGame() {
    const all = readLive();
    const usable = (r) => r && r.v === 1 && !r.over && Date.now() - r.at < GONE_AFTER * 2;
    if (usable(all[tabId])) return { ...all[tabId], key: tabId };
    const others = Object.entries(all).filter(([k, r]) => k !== tabId && usable(r) && Date.now() - r.at > 15000).sort((a, b) => b[1].at - a[1].at);
    return others.length ? { ...others[0][1], key: others[0][0] } : null;
  }

  function rejoin() {
    const r = savedGame();
    if (!r) { renderLobby(); return; }
    const all = readLive();
    delete all[r.key];
    writeLive(all);
    ensurePool({ sk: r.sk, pk: W.key_public(r.sk) });
    startGame(r.opp, r.id, r.color, r.tc, { moves: moveList((r.ms || []).join(' ')) || [], clocks: r.clocks, resume: { q: r.q, seen: r.seen, started: r.started, e: r.e, tb: r.tb, quota: r.quota } });
  }

  function forget() {
    const r = savedGame();
    if (r) {
      dropLive(r.key);
      ensurePool({ sk: r.sk, pk: W.key_public(r.sk) });
      direct(r.opp.pk, { t: 'bye', g: r.id }).catch(() => {});
    }
    renderLobby();
  }

  let built = false;
  function build() {
    const box = $('onlineOpts');
    if (!box || built) return;
    built = true;
    box.innerHTML = `
      <p class="msg bad" id="onBroken" hidden>Online play can't start on this copy of the site: its WebAssembly file was built from out-of-date sources and has no key functions. Rebuild it from the complete source, including crates/web/src/keys.rs.</p>
      <div id="onRejoin" class="match-ask" hidden></div>
      <label class="field" for="onName">Your name for this browser
        <input type="text" id="onName" maxlength="20" autocomplete="nickname" spellcheck="false">
      </label>
      <div class="row on-go"><button class="primary" id="onFind">Find an opponent</button><button id="onStop" hidden>Stop looking</button></div>
      <p class="msg" id="onStatus" aria-live="polite"></p>
      <p class="look-label" id="onTcLabel">Time control</p>
      <div class="tc-grid" id="onTc" role="radiogroup" aria-labelledby="onTcLabel">${[{ id: 'any', label: 'Any' }, ...ONLINE_TCS].map((t) => `<button type="button" role="radio" data-tc="${t.id}" aria-checked="false">${t.label}</button>`).join('')}</div>
      <p class="field-note">Moves go through public relays, never straight between you, so your opponent can't see your IP address, and they're encrypted end to end. No account and no rating. Your opponent sees your name and your piece style.</p>
      <details class="on-relays"><summary>Relays <span class="muted small" id="onRelayState"></span></summary>
        <label class="field" for="onRelayList">One relay address per line (wss://…)
          <textarea id="onRelayList" rows="5" spellcheck="false" autocomplete="off"></textarea>
        </label>
        <div class="row"><button id="onRelaySave">Save</button><button id="onRelayReset">Use the defaults</button></div>
      </details>`;
    $('onName').value = P.name;
    $('onName').addEventListener('change', () => {
      const n = cleanName($('onName').value);
      P.name = n || P.name;
      $('onName').value = P.name;
      savePrefs();
    });
    const pickTc = (id) => {
      P.tc = id;
      savePrefs();
      if (O.phase === 'seeking') startSeeking();
      renderLobby();
    };
    $('onTc').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tc]');
      if (b) pickTc(b.dataset.tc);
    });
    $('onTc').addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const all = [...$('onTc').querySelectorAll('[data-tc]')];
      const i = all.findIndex((b) => b.dataset.tc === P.tc);
      const next = all[(i + step + all.length) % all.length];
      pickTc(next.dataset.tc);
      next.focus();
    });
    $('onFind').addEventListener('click', () => {
      const n = cleanName($('onName').value);
      if (n) { P.name = n; savePrefs(); }
      startSeeking();
    });
    $('onStop').addEventListener('click', () => stopSeeking({ keepPool: false }));
    $('onRelayList').value = relayUrls().join('\n');
    $('onRelaySave').addEventListener('click', () => {
      const list = cleanRelayList($('onRelayList').value);
      if (!list.length) { ctx.toast('Add at least one wss:// relay address.'); return; }
      P.relays = list;
      savePrefs();
      $('onRelayList').value = list.join('\n');
      if (!O.game) { O.pool?.close(); O.pool = null; if (O.phase === 'seeking') startSeeking(); }
      ctx.toast(`Saved ${list.length} relay${list.length === 1 ? '' : 's'}.`);
      renderLobby();
    });
    $('onRelayReset').addEventListener('click', () => {
      P.relays = null;
      savePrefs();
      $('onRelayList').value = DEFAULT_RELAYS.join('\n');
      if (!O.game) { O.pool?.close(); O.pool = null; if (O.phase === 'seeking') startSeeking(); }
      renderLobby();
    });
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-on]');
      if (!b) return;
      if (b.dataset.on === 'rejoin') rejoin();
      else if (b.dataset.on === 'forget') forget();
    });
  }

  function renderLobby() {
    build();
    const box = $('onlineOpts');
    if (!box) return;
    for (const b of box.querySelectorAll('#onTc [data-tc]')) { const on = b.dataset.tc === P.tc; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
    const seeking = O.phase === 'seeking';
    $('onBroken').hidden = ready();
    $('onFind').disabled = !ready();
    $('onFind').hidden = seeking || O.phase === 'playing';
    $('onStop').hidden = !seeking;
    const st = $('onStatus');
    const others = [...O.seekers.values()].filter((s) => Date.now() - s.at < SEEN_FOR);
    const sameTc = others.filter((s) => fits(P.tc, s.tc)).length;
    if (seeking) {
      const secs = Math.floor((Date.now() - O.seek.since) / 1000);
      const conn = O.relay.open ? '' : ' Connecting to the relays…';
      st.className = 'msg';
      const tcText = P.tc === 'any' ? 'any time control' : tcLabel(parseTc(P.tc));
      const count = others.length ? `${others.length} other${others.length === 1 ? '' : 's'} looking${sameTc !== others.length ? `, ${sameTc} for this time control` : ''}.` : 'Nobody else is looking right now.';
      st.textContent = `Looking for an opponent (${tcText})… ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}. ${count}${conn}`;
    } else if (O.phase === 'playing' && O.game) {
      st.className = 'msg muted';
      st.textContent = `In a game with ${O.game.opp.name}.`;
    } else {
      st.className = 'msg muted';
      st.textContent = '';
    }
    const rs = $('onRelayState');
    if (rs) rs.textContent = O.pool ? `· ${O.relay.open} of ${O.relay.total} connected` : '';
    const rj = $('onRejoin');
    const sv = O.phase !== 'playing' ? savedGame() : null;
    rj.hidden = !sv;
    if (sv) rj.innerHTML = `<p>You were in a game with ${esc(sv.opp.name)}.</p><div class="row"><button class="primary" data-on="rejoin">Rejoin the game</button><button data-on="forget">Leave it</button></div>`;
  }

  return {
    state: O,
    render: renderLobby,
    localMove,
    onOver: onMatchOver,
    stop: () => { stopSeeking({ keepPool: !!O.game }); },
    savedGame,
    rejoin,
    leave,
    get phase() { return O.phase; },
  };
}
