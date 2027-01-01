import { chesscomHistory } from './imports.js';
import { lichessSession, lichessExplorer } from './lichess.js';
import { colorName } from './chess-util.js';
import { logActivity } from './plan.js';

const MASTERS = 'https://explorer.lichess.org/masters';
const STATS_KEY = 'openingStats';
const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => `${Math.round(x * 100)}%`;

export function createOpenings(ctx) {
  const { esc, board, info } = ctx;
  const fixUci = (fen, u) => {
    if (!/^(e1[ah]1|e8[ah]8)$/.test(u || '')) return u;
    const alt = u.slice(0, 2) + (u[2] === 'h' ? 'g' : 'c') + u[3];
    const legal = info(fen).legal || [];
    return legal.some((m) => m.u === u) ? u : legal.some((m) => m.u === alt) ? alt : u;
  };
  const O = {
    box: null, user: ctx.myNames()[0] || '', color: ctx.store.get('openColor', 'w'), mode: ctx.store.get('openMode', 'mine'),
    games: null, tree: null, loading: null, error: null, drill: null, masters: new Map(), band: new Map(), gen: 0,
    stats: ctx.store.get(STATS_KEY, {}),
  };

  async function loadGames() {
    if (!O.user) { O.error = 'Type your chess.com username first.'; render(); return; }
    O.loading = 'Getting your games from chess.com…';
    O.error = null;
    render();
    try {
      const games = await chesscomHistory(O.user, { months: 6, onStatus: (m) => { O.loading = m; render(); } });
      ctx.rememberName(O.user);
      O.games = games.filter((g) => (g.rules || 'chess') === 'chess');
      buildTree();
      O.loading = null;
    } catch (err) {
      O.loading = null;
      O.error = err.message;
    }
    render();
  }

  function buildTree() {
    const me = O.user.toLowerCase();
    const tree = new Map();
    let n = 0;
    for (const g of O.games || []) {
      const white = g.white?.username?.toLowerCase() === me;
      const black = g.black?.username?.toLowerCase() === me;
      if ((O.color === 'w' && !white) || (O.color === 'b' && !black)) continue;
      const mine = white ? g.white : g.black;
      const score = mine.result === 'win' ? 1 : ['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'].includes(mine.result) ? 0.5 : 0;
      const p = ctx.parseMoves(g.pgn || '');
      if (!p) continue;
      n++;
      let fen = p.start_fen;
      for (const m of p.moves.slice(0, 20)) {
        const k = key(fen);
        let e = tree.get(k);
        if (!e) { e = { fen, n: 0, moves: new Map() }; tree.set(k, e); }
        e.n++;
        let x = e.moves.get(m.u);
        if (!x) { x = { u: m.u, s: m.s, n: 0, score: 0 }; e.moves.set(m.u, x); }
        x.n++;
        x.score += score;
        fen = m.fen;
      }
    }
    O.tree = tree;
    O.treeGames = n;
    const latest = (O.games || []).slice().reverse().find((g) => g.time_class === 'rapid' && [g.white?.username, g.black?.username].map((x) => x?.toLowerCase()).includes(me))
      || (O.games || []).slice().reverse().find((g) => [g.white?.username, g.black?.username].map((x) => x?.toLowerCase()).includes(me));
    if (latest) O.myRating = (latest.white?.username?.toLowerCase() === me ? latest.white : latest.black).rating;
  }

  async function mastersAt(fen) {
    const k = key(fen);
    if (O.masters.has(k)) return O.masters.get(k);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    let j;
    try {
      const r = await fetch(`${MASTERS}?fen=${encodeURIComponent(fen)}&moves=12&topGames=0`, { headers: { Accept: 'application/json' }, signal: ctl.signal });
      if (!r.ok) throw new Error(r.status === 429 ? 'lichess asked to slow down. Try again in a minute.' : `The masters database answered ${r.status}.`);
      j = await r.json();
    } catch (err) {
      throw err?.name === 'AbortError' ? new Error('The masters database didn\'t answer in time. Try again.') : err;
    } finally { clearTimeout(timer); }
    const total = (j.white || 0) + (j.draws || 0) + (j.black || 0);
    const white = fen.split(' ')[1] === 'w';
    const moves = (j.moves || []).map((m) => {
      const n = m.white + m.draws + m.black;
      return { u: fixUci(fen, m.uci), s: m.san, n, share: total ? n / total : 0, score: n ? ((white ? m.white : m.black) + m.draws / 2) / n : null };
    });
    const out = { total, moves };
    O.masters.set(k, out);
    return out;
  }

  async function bandAt(fen) {
    const k = key(fen);
    if (O.band.has(k)) return O.band.get(k);
    const myRating = O.myRating || 1500;
    const groups = [1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];
    const g = groups.reduce((a, b) => (Math.abs(b - myRating) < Math.abs(a - myRating) ? b : a));
    const j = await lichessExplorer(fen, { ratings: [g], speeds: ['blitz', 'rapid', 'classical'], topGames: 0, moves: 12 });
    const total = (j.white || 0) + (j.draws || 0) + (j.black || 0);
    const white = fen.split(' ')[1] === 'w';
    const moves = (j.moves || []).map((m) => { const n = m.white + m.draws + m.black; return { u: fixUci(fen, m.uci), s: m.san, n, share: total ? n / total : 0, score: n ? ((white ? m.white : m.black) + m.draws / 2) / n : null }; });
    const out = { total, moves, group: g };
    O.band.set(k, out);
    return out;
  }

  function repertoireHtml() {
    if (!O.tree) return '';
    const rows = [...O.tree.values()].filter((e) => e.fen.split(' ')[1] === O.color && e.n >= 3)
      .sort((a, b) => b.n - a.n).slice(0, 12);
    if (!rows.length) return `<p class="field-note">Not enough games as ${colorName(O.color)} to see a repertoire.</p>`;
    const body = rows.map((e) => {
      const ms = [...e.moves.values()].sort((a, b) => b.n - a.n);
      const main = ms[0];
      const line = lineTo(e.fen);
      const m = O.masters.get(key(e.fen));
      const mm = m?.moves.find((x) => x.u === main.u);
      const note = !m ? '<span class="muted">…</span>' : !m.total ? '<span class="muted">not in master games</span>'
        : mm ? `${pct(mm.share)} of masters${mm.share < 0.03 ? ' <span class="k-inaccuracy">(rare)</span>' : ''}` : `<span class="k-mistake">masters never play it</span> (they play ${esc(m.moves[0]?.s || '?')})`;
      return `<tr><td>${esc(line || 'Start')}</td><td><b>${esc(main.s)}</b> <span class="muted">${main.n} of ${e.n} · ${pct(main.score / main.n)}</span></td><td>${note}</td></tr>`;
    }).join('');
    return `<h3 class="rv-h">Your moves as ${colorName(O.color)} <span class="muted small">(${O.treeGames} games)</span></h3>
      <table class="rv-table"><thead><tr><th>After</th><th>You play (score)</th><th>Masters</th></tr></thead><tbody>${body}</tbody></table>`;
  }

  function lineTo(fen) {
    if (!O.tree) return '';
    const target = key(fen);
    const start = [...O.tree.values()].find((e) => e.fen.split(' ')[0] === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR');
    if (!start) return '';
    const q = [[start.fen, []]];
    const seen = new Set([key(start.fen)]);
    while (q.length) {
      const [f, path] = q.shift();
      if (key(f) === target) return path.map((s, i) => (i % 2 ? s : `${i / 2 + 1}. ${s}`)).join(' ');
      const e = O.tree.get(key(f));
      if (!e || path.length > 20) continue;
      for (const m of [...e.moves.values()].sort((a, b) => b.n - a.n)) {
        const nf = ctx.apply(f, m.u).fen;
        if (seen.has(key(nf))) continue;
        seen.add(key(nf));
        q.push([nf, [...path, m.s]]);
      }
    }
    return '';
  }

  async function fillMasters(gen) {
    if (!O.tree) return;
    const rows = [...O.tree.values()].filter((e) => e.fen.split(' ')[1] === O.color && e.n >= 3).sort((a, b) => b.n - a.n).slice(0, 12);
    for (const e of rows) {
      if (gen !== O.gen) return;
      if (O.masters.has(key(e.fen))) continue;
      try { await mastersAt(e.fen); } catch { return; }
      render();
      await sleep(150);
    }
  }

  function weightedPick(list) {
    const tot = list.reduce((a, x) => a + x.w, 0);
    let r = Math.random() * tot;
    for (const x of list) { r -= x.w; if (r <= 0) return x; }
    return list[list.length - 1];
  }

  async function startDrill() {
    O.gen++;
    O.drill = { fen: ctx.startFen, last: null, line: [], right: 0, wrong: 0, msg: '', cls: '', state: 'thinking', expect: null, tried: 0 };
    ctx.setOrientation(O.color === 'w' ? 'white' : 'black');
    render();
    await step(O.gen);
  }

  async function sourceMoves(fen) {
    if (O.mode === 'mine') {
      const e = O.tree?.get(key(fen));
      if (!e) return null;
      return [...e.moves.values()].map((m) => ({ u: m.u, s: m.s, w: m.n, score: m.score / m.n, n: m.n }));
    }
    const src = O.mode === 'band' ? await bandAt(fen) : await mastersAt(fen);
    if (src.total < (O.mode === 'band' ? 30 : 50)) return null;
    return src.moves.filter((m) => m.share >= 0.03).map((m) => ({ u: m.u, s: m.s, w: m.n, score: m.score, share: m.share, n: m.n }));
  }

  async function step(gen) {
    const d = O.drill;
    const turn = d.fen.split(' ')[1];
    const ply = d.line.length;
    let moves;
    try { moves = ply >= 20 ? null : await sourceMoves(d.fen); } catch (err) { if (gen === O.gen) { d.state = 'done'; d.msg = err.message; d.cls = 'bad'; render(); ctx.render(); } return; }
    if (gen !== O.gen) return;
    if (!moves || !moves.length) { finishLine(); return; }
    if (turn !== O.color) {
      const pool = moves.filter((m) => m.w >= Math.max(1, moves.reduce((a, x) => Math.max(a, x.w), 0) * 0.08));
      const m = weightedPick(pool);
      await sleep(350);
      if (gen !== O.gen) return;
      play(m.u, m.s);
      d.state = 'thinking';
      render();
      ctx.render();
      return step(gen);
    }
    const sorted = moves.slice().sort((a, b) => b.w - a.w);
    if (O.mode === 'mine' && sorted[0].n < 2) { finishLine(); return; }
    d.expect = O.mode === 'mine' ? [sorted[0]] : sorted.filter((m) => m.share >= 0.15 || m === sorted[0]);
    d.state = 'user';
    d.tried = 0;
    const k = key(d.fen);
    const st = O.stats[k];
    d.msg = `Your move${st?.wrong ? ` (you've missed this one ${st.wrong} time${st.wrong === 1 ? '' : 's'})` : ''}.`;
    d.cls = '';
    render();
    ctx.render();
  }

  function play(u, s) {
    const d = O.drill;
    const r = ctx.apply(d.fen, u);
    d.fen = r.fen;
    d.last = [u.slice(0, 2), u.slice(2, 4)];
    d.line.push(s || r.san);
  }

  function onMove(u) {
    const d = O.drill;
    if (!d || d.state !== 'user') return;
    const k = key(d.fen);
    const st = O.stats[k] || (O.stats[k] = { right: 0, wrong: 0 });
    const hit = d.expect.find((m) => m.u === u);
    const main = d.expect[0];
    if (hit) {
      if (d.tried === 0) { d.right++; st.right++; }
      d.msg = O.mode === 'mine' ? `✓ ${hit.s}: your move here (${hit.n} games, ${pct(hit.score)}).` : `✓ ${hit.s}: ${pct(hit.share)} of ${O.mode === 'band' ? 'players at your rating' : 'masters'} play it${hit.score != null ? `, scoring ${pct(hit.score)}` : ''}.`;
      d.cls = 'good';
      ctx.store.set(STATS_KEY, O.stats);
      logActivity('drills');
      play(u, hit.s);
      d.state = 'thinking';
      render();
      ctx.render();
      step(O.gen);
      return;
    }
    d.tried++;
    if (d.tried === 1) { d.wrong++; st.wrong++; }
    ctx.store.set(STATS_KEY, O.stats);
    const san = ctx.apply(d.fen, u).san;
    d.msg = O.mode === 'mine' ? `Not ${san}: you usually play ${main.s} here (${main.n} games). Try it.` : `${san} isn't a main move here. ${d.expect.map((m) => `${m.s} (${pct(m.share)})`).join(', ')}. Try again.`;
    d.cls = 'bad';
    d.hint = main.u;
    render();
    ctx.render();
  }

  function finishLine() {
    const d = O.drill;
    d.state = 'done';
    d.msg = `End of the line after ${d.line.length} moves (plies): ${d.right} right first time, ${d.wrong} missed.`;
    d.cls = d.wrong ? 'warn' : 'good';
    render();
    ctx.render();
  }

  function render() {
    if (!O.box) return;
    const signed = !!lichessSession();
    const modes = [['mine', 'My repertoire'], ['masters', 'Masters\' main lines'], ...(signed ? [['band', 'At my rating (lichess)']] : [])];
    if (O.mode === 'band' && !signed) O.mode = 'masters';
    const d = O.drill;
    let body = '';
    if (O.loading) body = `<p class="muted">${esc(O.loading)}</p>`;
    else if (O.error) body = `<p class="msg bad">${esc(O.error)}</p>`;
    if (d) {
      const line = d.line.map((s, i) => (i % 2 ? s : `${i / 2 + 1}. ${s}`)).join(' ');
      body += `<p class="field-note">${esc(line || 'From the start')}</p><p class="pz-say ${d.cls ? 'msg ' + d.cls : ''}">${esc(d.msg)}</p>
        <div class="row">${d.state === 'user' ? '<button data-op="hint">Hint</button>' : ''}<button data-op="drill" class="primary">${d.state === 'done' ? 'Another line' : 'Start over'}</button><button data-op="stop">Stop</button></div>`;
    } else {
      body += `<div class="row"><button data-op="drill" class="primary"${O.mode === 'mine' && !O.tree ? ' disabled' : ''}>Drill a line</button></div>`
        + (O.mode === 'mine' && !O.tree ? '<p class="field-note">Load your games first: the drill plays the replies you meet and checks you play your usual move.</p>' : '')
        + repertoireHtml();
    }
    O.box.innerHTML = `<div class="ls-head"><button data-ls="list">← Train</button><h3>Opening trainer</h3></div>
      <p class="field-note">${O.mode === 'mine' ? 'Your repertoire from your chess.com games (the last six months).' : O.mode === 'band' ? 'What lichess players around your rating play (blitz, rapid and classical).' : 'The main lines of master games (lichess masters database).'}</p>
      <div class="import-row"><input id="openUser" type="text" value="${esc(O.user)}" placeholder="chess.com username" autocomplete="off" spellcheck="false" aria-label="chess.com username"><button data-op="load">${O.tree ? 'Reload' : 'Load my games'}</button></div>
      <div class="seg" id="openMode">${modes.map(([v, l]) => `<button data-op="mode" data-v="${v}" aria-pressed="${O.mode === v}">${l}</button>`).join('')}</div>
      <div class="seg" id="openColor"><button data-op="color" data-v="w" aria-pressed="${O.color === 'w'}">As White</button><button data-op="color" data-v="b" aria-pressed="${O.color === 'b'}">As Black</button></div>
      ${body}`;
  }

  function renderBoard() {
    const d = O.drill;
    board.setBadges([]);
    board.setMarks({});
    if (!d) { board.mode = 'view'; board.setLegal(null); board.setArrows([]); board.setFen(ctx.startFen, {}); ctx.status('Opening trainer'); return; }
    const inf = info(d.fen);
    board.mode = 'play';
    board.setFen(d.fen, { lastMove: d.last, check: inf.check });
    board.setArrows(d.showHint && d.hint ? [{ from: d.hint.slice(0, 2), to: d.hint.slice(2, 4), cls: 'a-hint' }] : []);
    board.setLegal(d.state === 'user' ? { color: O.color, dests: ctx.destsOf(inf), onMove } : null);
    ctx.status(d.state === 'user' ? 'Your move' : d.state === 'done' ? 'Line done' : '…');
  }

  function onClick(e) {
    const b = e.target.closest('[data-op]');
    if (!b) return false;
    const act = b.dataset.op;
    if (act === 'load') { O.user = (O.box.querySelector('#openUser')?.value || '').trim(); loadGames().then(() => fillMasters(++O.gen)); }
    else if (act === 'mode') { O.mode = b.dataset.v; ctx.store.set('openMode', O.mode); O.drill = null; O.gen++; render(); ctx.render(); }
    else if (act === 'color') { O.color = b.dataset.v; ctx.store.set('openColor', O.color); if (O.games) buildTree(); O.drill = null; O.gen++; render(); ctx.render(); fillMasters(O.gen); }
    else if (act === 'drill') startDrill();
    else if (act === 'stop') { O.gen++; O.drill = null; render(); ctx.render(); }
    else if (act === 'hint' && O.drill) { O.drill.showHint = true; O.drill.hint = O.drill.expect?.[0]?.u; if (O.drill.tried === 0) { O.drill.tried = 1; O.drill.wrong++; } ctx.render(); }
    else return false;
    return true;
  }

  function open(box) {
    O.box = box;
    O.drill = null;
    O.user = O.user || ctx.myNames()[0] || '';
    render();
    ctx.render();
    if (O.tree) fillMasters(++O.gen);
  }

  function close() { O.gen++; O.drill = null; O.box = null; }

  return { open, close, render, renderBoard, onClick, state: O };
}
