import { mapOf, attacksFrom, attackers, targetsOf, VALUE, NAME, colorOf, other, colorName, sideOf, balance, materialWords } from './chess-util.js';
import { see } from './classify.js';
import { mateName } from './mates.js';
import { winPercent } from './accuracy.js';

const FILES = 'abcdefgh';
const CENTRE = new Set(['d4', 'e4', 'd5', 'e5']);
const fileOf = (s) => s.charCodeAt(0) - 97;
const rankOf = (s) => s.charCodeAt(1) - 49;
const squareAt = (f, r) => (f >= 0 && f < 8 && r >= 0 && r < 8 ? FILES[f] + (r + 1) : null);
const roleOf = (p) => p.toLowerCase();
const worth = (p) => (roleOf(p) === 'k' ? 100 : VALUE[roleOf(p)]);
const word = (t) => NAME[t] || 'piece';
const backRank = (c) => (c === 'w' ? 0 : 7);
const forward = (c) => (c === 'w' ? 1 : -1);
const andList = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function moveLabel(fenBefore, san) {
  const parts = fenBefore.split(' ');
  const num = +(parts[5] || 1) || 1;
  return parts[1] === 'b' ? `${num}… ${san}` : `${num}. ${san}`;
}

export function sanLine(fen, moves, n = moves.length) {
  const parts = fen.split(' ');
  let ply = parts[1] === 'b' ? 1 : 0;
  const base = +(parts[5] || 1) || 1;
  return moves.slice(0, n).map((m, k) => {
    const num = base + Math.floor(ply / 2);
    const s = ply % 2 === 0 ? `${num}. ${m.s}` : k === 0 ? `${num}… ${m.s}` : m.s;
    ply++;
    return s;
  }).join(' ');
}

export function evalWords(score, side) {
  if (!score) return '';
  if (score.mate != null) {
    const good = score.mate > 0;
    return good ? `${colorName(side)} has a forced mate` : `${colorName(other(side))} has a forced mate`;
  }
  const cp = score.cp ?? 0, a = Math.abs(cp), who = colorName(cp >= 0 ? side : other(side));
  if (a < 40) return 'the position is balanced';
  if (a < 110) return `${who} is slightly better`;
  if (a < 250) return `${who} is clearly better`;
  if (a < 600) return `${who} is winning`;
  return `${who} is completely winning`;
}

export function scoreText(score, side) {
  if (!score) return '';
  const white = side === 'w' ? score : score.mate != null ? { mate: -score.mate } : { cp: -(score.cp ?? 0) };
  if (white.mate != null) return `${white.mate > 0 ? '' : '-'}M${Math.abs(white.mate)}`;
  const v = (white.cp ?? 0) / 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
}

function hanging(map, color) {
  const out = [];
  for (const [s, p] of map) {
    if (colorOf(p) !== color || roleOf(p) === 'k') continue;
    const loss = see(map, s, other(color));
    if (loss > 0) out.push({ sq: s, piece: roleOf(p), loss });
  }
  return out;
}

const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function linesOfPiece(map, color) {
  const out = [];
  for (const [s, p] of map) {
    if (colorOf(p) !== color) continue;
    const t = roleOf(p);
    if (!'brq'.includes(t)) continue;
    const dirs = t === 'b' ? DIAG : t === 'r' ? ORTHO : [...DIAG, ...ORTHO];
    for (const [df, dr] of dirs) {
      const seen = [];
      for (let k = 1; k < 8 && seen.length < 2; k++) {
        const q = squareAt(fileOf(s) + df * k, rankOf(s) + dr * k);
        if (!q) break;
        const x = map.get(q);
        if (!x) continue;
        if (colorOf(x) === color) break;
        seen.push(q);
      }
      if (seen.length === 2) out.push({ by: s, near: seen[0], far: seen[1] });
    }
  }
  return out;
}

function pinsAndSkewers(map, color) {
  const pins = [], skewers = [];
  for (const l of linesOfPiece(map, color)) {
    const a = map.get(l.near), b = map.get(l.far), by = map.get(l.by);
    if (roleOf(b) === 'k' || worth(b) > worth(a)) {
      if (worth(a) > 1 || roleOf(b) === 'k') pins.push({ by: l.by, pinned: l.near, piece: roleOf(a), behind: l.far, to: roleOf(b) });
    } else if ((roleOf(a) === 'k' || worth(a) > worth(by)) && worth(b) >= 3) skewers.push({ by: l.by, front: l.near, piece: roleOf(a), behind: l.far, to: roleOf(b) });
  }
  return { pins, skewers };
}

function pawnFiles(map, color) {
  const files = new Array(8).fill(0);
  for (const [s, p] of map) if (p === (color === 'w' ? 'P' : 'p')) files[fileOf(s)]++;
  return files;
}

function isPassed(map, sq, color) {
  const f = fileOf(sq), r = rankOf(sq), d = forward(color);
  const enemy = color === 'w' ? 'p' : 'P';
  for (const [s, p] of map) {
    if (p !== enemy) continue;
    if (Math.abs(fileOf(s) - f) <= 1 && (rankOf(s) - r) * d > 0) return false;
  }
  return true;
}

export function holes(map, color) {
  const own = color === 'w' ? 'P' : 'p';
  const pawns = [...map].filter(([, p]) => p === own).map(([s]) => s);
  const d = forward(color);
  const out = new Set();
  const ranks = color === 'w' ? [2, 3, 4, 5] : [5, 4, 3, 2];
  for (let f = 0; f < 8; f++) {
    for (const r of ranks) {
      const sq = squareAt(f, r);
      const guard = pawns.some((ps) => Math.abs(fileOf(ps) - f) === 1 && (r - rankOf(ps)) * d > 0);
      if (!guard) out.add(sq);
    }
  }
  return out;
}

function kingSquare(map, color) {
  for (const [s, p] of map) if (p === (color === 'w' ? 'K' : 'k')) return s;
  return null;
}

function between(a, b) {
  const df = Math.sign(fileOf(b) - fileOf(a)), dr = Math.sign(rankOf(b) - rankOf(a));
  const out = [];
  if (!(fileOf(a) === fileOf(b) || rankOf(a) === rankOf(b) || Math.abs(fileOf(b) - fileOf(a)) === Math.abs(rankOf(b) - rankOf(a)))) return out;
  for (let f = fileOf(a) + df, r = rankOf(a) + dr; f !== fileOf(b) || r !== rankOf(b); f += df, r += dr) out.push(squareAt(f, r));
  return out;
}

const canTake = (inf, sq) => !!inf?.legal?.some((m) => m.u.slice(2, 4) === sq);

export function moveFacts(fenBefore, u, fenAfter, infoAfter = null) {
  const before = mapOf(fenBefore), after = mapOf(fenAfter);
  const me = sideOf(fenBefore), opp = other(me);
  const from = u.slice(0, 2), to = u.slice(2, 4);
  const p = before.get(from);
  if (!p) return null;
  const t = roleOf(p);
  const myKing = kingSquare(before, me);
  const checkers = myKing ? attackers(before, myKing, opp) : [];
  let evasion = null;
  if (checkers.length) {
    if (t === 'k') evasion = 'king';
    else if (checkers.includes(to)) evasion = 'capture';
    else if (checkers.some((c) => between(c, myKing).includes(to))) evasion = 'block';
  }
  let captured = before.get(to) && colorOf(before.get(to)) === opp ? roleOf(before.get(to)) : null;
  if (!captured && t === 'p' && from[0] !== to[0]) captured = 'p';
  const castle = t === 'k' && Math.abs(fileOf(to) - fileOf(from)) >= 2 ? (fileOf(to) > fileOf(from) ? 'short' : 'long') : null;
  const promo = u.length > 4 ? u[4] : null;
  const check = !!infoAfter?.check;
  const mate = infoAfter?.outcome?.kind === 'checkmate';
  const stalemate = infoAfter?.outcome?.kind === 'stalemate';
  const nowTargets = castle ? [] : targetsOf(after, to);
  const oldTargets = castle ? [] : targetsOf(before, from).map((x) => x.sq);
  const newTargets = nowTargets.filter((x) => !oldTargets.includes(x.sq));
  const mine = t === 'k' ? 0 : VALUE[t];
  const heavy = nowTargets.filter((x) => x.piece === 'k' || (VALUE[x.piece] >= 3 && (VALUE[x.piece] > mine || !attackers(after, x.sq, opp).length)));
  const safeSquare = see(after, to, opp) <= 0;
  const fork = heavy.length >= 2 && (safeSquare || heavy.some((x) => x.piece === 'k')) ? heavy : [];
  const discovered = [];
  for (const [s, q] of after) {
    if (colorOf(q) !== me || s === to || before.get(s) !== q) continue;
    const was = targetsOf(before, s).map((x) => x.sq);
    for (const x of targetsOf(after, s)) {
      if (!was.includes(x.sq) && (x.piece === 'k' || VALUE[x.piece] >= 3)) discovered.push({ by: s, piece: roleOf(q), sq: x.sq, target: x.piece });
    }
  }
  const ps0 = pinsAndSkewers(before, me), ps1 = pinsAndSkewers(after, me);
  const pins = ps1.pins.filter((x) => !ps0.pins.some((y) => y.pinned === x.pinned && y.behind === x.behind));
  const skewers = ps1.skewers.filter((x) => !ps0.skewers.some((y) => y.front === x.front && y.behind === x.behind));
  const hangBefore = hanging(before, me), hangAfter = hanging(after, me);
  const defends = hangBefore.filter((h) => h.sq !== from && !hangAfter.some((x) => x.sq === h.sq) && after.get(h.sq) === before.get(h.sq) && h.sq !== to);
  const escapes = !castle && hangBefore.some((h) => h.sq === from) && !hangAfter.some((x) => x.sq === to);
  const leaves = hangAfter.filter((h) => !hangBefore.some((x) => x.sq === h.sq && x.loss >= h.loss) || h.sq === to).filter((h) => h.loss >= 1 && (!infoAfter?.legal || canTake(infoAfter, h.sq)));
  const guards = [];
  if (!captured && !castle) {
    const nowCovers = attacksFrom(after, to);
    const wasCovers = attacksFrom(before, from);
    for (const q of nowCovers) {
      const x = after.get(q);
      if (!x || colorOf(x) !== me || roleOf(x) === 'k' || wasCovers.includes(q)) continue;
      if (attackers(after, q, opp).length) guards.push({ sq: q, piece: roleOf(x) });
    }
  }
  const earlyQueen = t === 'q' && rankOf(from) === backRank(me) && +(fenBefore.split(' ')[5] || 1) <= 8 && !captured;
  const theirsBefore = hanging(before, opp), theirsAfter = hanging(after, opp);
  const ignored = theirsBefore.length && !captured ? theirsBefore.filter((h) => theirsAfter.some((x) => x.sq === h.sq)) : [];
  const develops = (t === 'n' || t === 'b') && rankOf(from) === backRank(me) && rankOf(to) !== backRank(me);
  const centre = CENTRE.has(to) && (t === 'p' || t === 'n');
  const retreat = t !== 'p' && t !== 'k' && !captured && (rankOf(to) - rankOf(from)) * forward(me) < 0;
  const f = fileOf(to);
  const mineFiles = pawnFiles(after, me), theirFiles = pawnFiles(after, opp);
  const rookFile = t === 'r' && fileOf(from) !== f ? (mineFiles[f] === 0 ? (theirFiles[f] === 0 ? 'open' : 'half-open') : null) : null;
  const seventh = (t === 'r' || t === 'q') && rankOf(to) === (me === 'w' ? 6 : 1) && rankOf(from) !== rankOf(to);
  let opens = null;
  if (t === 'p' && captured) {
    const was = pawnFiles(before, me)[fileOf(from)];
    if (was === 1 && mineFiles[fileOf(from)] === 0) opens = FILES[fileOf(from)];
  }
  const passed = t === 'p' && !promo && isPassed(after, to, me) ? (isPassed(before, from, me) ? 'pushes' : 'creates') : null;
  const k = kingSquare(before, me);
  let cover = false;
  if (t === 'p' && k && rankOf(k) === backRank(me) && Math.abs(fileOf(from) - fileOf(k)) <= 1 && (fileOf(k) >= 5 || fileOf(k) <= 2) && rankOf(from) === backRank(me) + forward(me)) cover = true;
  const theirKing = kingSquare(after, opp);
  let nearKing = 0;
  if (theirKing && !castle) for (const s of attacksFrom(after, to)) if (Math.max(Math.abs(fileOf(s) - fileOf(theirKing)), Math.abs(rankOf(s) - rankOf(theirKing))) <= 1) nearKing++;
  let luft = false;
  if (t === 'p' && k && rankOf(k) === backRank(me) && Math.abs(fileOf(from) - fileOf(k)) <= 1 && (fileOf(from) === 0 || fileOf(from) === 7 || Math.abs(fileOf(from) - fileOf(k)) === 0) && Math.abs(rankOf(to) - rankOf(from)) === 1 && (fileOf(k) >= 6 || fileOf(k) <= 1)) luft = true;
  const denied = [];
  if (t === 'p' && !captured) {
    const d = forward(me);
    for (const df of [-1, 1]) {
      const q = squareAt(fileOf(to) + df, rankOf(to) + d);
      if (!q || before.get(q)) continue;
      const wasCovered = attackers(before, q, me).some((s) => roleOf(before.get(s)) === 'p');
      if (wasCovered) continue;
      for (const [s2, x] of before) if (colorOf(x) === opp && 'nbq'.includes(roleOf(x)) && attacksFrom(before, s2).includes(q)) { denied.push({ sq: q, piece: roleOf(x), from: s2 }); break; }
    }
  }
  const weakens = [];
  if (t === 'p') {
    const h0 = holes(before, me), h1 = holes(after, me);
    for (const q of h1) if (!h0.has(q) && Math.abs(fileOf(q) - fileOf(from)) === 1 && 'cdef'.includes(q[0])) weakens.push(q);
  }
  const rooks = [...after].filter(([, x]) => x === (me === 'w' ? 'R' : 'r')).map(([s2]) => s2).filter((s2) => rankOf(s2) === backRank(me));
  const connects = rooks.length === 2 && !castle && (rankOf(from) === backRank(me)) && between(rooks[0], rooks[1]).every((q) => !after.has(q)) && !between(rooks[0], rooks[1]).every((q) => !before.has(q));
  return {
    me, opp, piece: t, from, to, captured, castle, promo, check, mate, stalemate, newTargets, fork, discovered, pins, skewers,
    defends, escapes, leaves, ignored, develops, centre, retreat, rookFile, seventh, opens, passed, cover, nearKing, evasion, luft, denied, connects, weakens, guards, earlyQueen,
  };
}

function targetName(x) {
  return x.piece === 'k' ? 'the king' : `the ${word(x.piece)}`;
}

function forkWords(list) {
  const xs = list.slice(0, 3);
  if (xs.length === 2 && xs[0].piece === xs[1].piece && xs[0].piece !== 'k') return `both ${word(xs[0].piece)}s`;
  return andList(xs.map(targetName));
}

export function factPhrases(f, { limit = 3, quiet = true } = {}) {
  if (!f) return [];
  const out = [];
  const add = (w, text) => out.push({ w, text });
  if (f.mate) add(100, 'delivers checkmate');
  else if (f.stalemate) add(90, 'stalemates the king');
  if (f.promo) add(80, `promotes to a ${word(f.promo)}`);
  if (f.castle) add(30, f.castle === 'short' ? 'castles kingside' : 'castles queenside');
  if (f.evasion === 'block') add(58, 'blocks the check');
  else if (f.evasion === 'king') add(58, 'steps out of check');
  if (f.captured) add(60, f.evasion === 'capture' ? `takes the checking ${word(f.captured)}` : f.captured === 'p' ? `takes the pawn on ${f.to}` : `takes the ${word(f.captured)} on ${f.to}`);
  if (f.fork.length >= 2 && !f.mate) add(75, `forks ${forkWords(f.fork)}`);
  else if (f.check && !f.mate) add(45, 'gives check');
  for (const d of f.discovered.slice(0, 1)) if (!f.mate) add(70, `uncovers an attack by the ${word(d.piece)} on ${d.by} against ${d.target === 'k' ? 'the king' : `the ${word(d.target)} on ${d.sq}`}`);
  for (const x of f.pins.filter((y) => y.piece !== 'p').slice(0, 1)) if (!f.mate) add(65, `pins the ${word(x.piece)} on ${x.pinned} to the ${word(x.to)}`);
  for (const x of f.skewers.slice(0, 1)) if (!f.mate) add(66, `skewers the ${word(x.piece)} and the ${word(x.to)} behind it`);
  if (!f.fork.length && !f.mate) {
    const hits = f.newTargets.filter((x) => x.piece !== 'k').sort((a, b) => VALUE[b.piece] - VALUE[a.piece]);
    if (hits.length) add(hits[0].piece === 'p' ? 14 : 40 + VALUE[hits[0].piece], `attacks the ${word(hits[0].piece)} on ${hits[0].sq}`);
  }
  if (f.escapes) add(35, `gets the ${word(f.piece)} out of danger`);
  for (const d of f.defends.slice(0, 1)) add(34, `protects the ${word(d.piece)} on ${d.sq}`);
  if (!f.defends.length && f.guards?.length) add(17, `guards the ${word(f.guards[0].piece)} on ${f.guards[0].sq}`);
  if (f.earlyQueen) add(16, 'brings the queen out early');
  if (f.passed === 'creates') add(33, 'creates a passed pawn');
  else if (f.passed === 'pushes' && (rankOf(f.to) >= 4 && f.me === 'w' || rankOf(f.to) <= 3 && f.me === 'b')) add(32, 'pushes the passed pawn');
  if (f.opens) add(31, `opens the ${f.opens}-file`);
  if (f.rookFile) add(29, `puts the rook on the ${f.rookFile} ${FILES[fileOf(f.to)]}-file`);
  if (f.seventh) add(28, `reaches the ${f.me === 'w' ? 'seventh' : 'second'} rank`);
  if (f.develops) add(25, `develops the ${word(f.piece)}`);
  if (f.centre && !f.captured) add(24, f.piece === 'p' ? 'takes space in the centre' : `puts the ${word(f.piece)} in the centre`);
  if (f.nearKing >= 3 && !f.check && !f.captured && f.piece !== 'p') add(23, 'eyes the squares around the enemy king');
  if (f.luft) add(21, 'makes room for the king to breathe');
  else if (f.cover) add(20, 'loosens the pawns in front of the king');
  if (f.denied?.length) add(22, `takes ${f.denied[0].sq} away from the ${word(f.denied[0].piece)}`);
  if (f.connects) add(19, 'connects the rooks');
  if (f.retreat && quiet && !f.escapes) add(10, `pulls the ${word(f.piece)} back`);
  if (f.weakens?.length) add(18, `gives up control of ${andList(f.weakens)} for good`);
  out.sort((a, b) => b.w - a.w);
  return out.slice(0, limit).map((x) => x.text);
}

export function describeMove(fenBefore, m, info) {
  const f = moveFacts(fenBefore, m.u, m.fen, info(m.fen));
  const bits = factPhrases(f);
  const warn = f?.leaves?.filter((h) => !(f.captured && h.sq === f.to && VALUE[f.captured] >= VALUE[h.piece])) || [];
  let text = bits.length ? `${moveLabel(fenBefore, m.s)} ${andList(bits)}` : `${moveLabel(fenBefore, m.s)} is a quiet move`;
  if (warn.length && !f.mate) text += `, but it leaves the ${word(warn[0].piece)} on ${warn[0].sq} ${warn[0].sq === f.to ? 'open to capture' : 'hanging'}`;
  return { facts: f, text: text + '.' };
}

const ORDER = ['q', 'r', 'b', 'n', 'p'];
export function piecesWords(list) {
  const counts = {};
  for (const t of list) if (t && t !== 'k') counts[t] = (counts[t] || 0) + 1;
  const num = ['', 'a', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
  const parts = ORDER.filter((t) => counts[t]).map((t) => (counts[t] === 1 ? `${t === 'p' ? 'a' : 'a'} ${word(t)}` : `${num[counts[t]] || counts[t]} ${word(t)}s`));
  return andList(parts);
}

function settle(steps, side) {
  const end = steps[steps.length - 1];
  let net = end.net;
  if (end.f?.captured && !end.f.mate) {
    const toMove = sideOf(end.fen);
    const gain = see(mapOf(end.fen), end.to, toMove);
    if (gain > 0) net += toMove === side ? gain : -gain;
  }
  return net;
}

function cancel(a, b) {
  const x = [...a], y = [...b];
  for (const t of [...x]) { const k = y.indexOf(t); if (k >= 0) { y.splice(k, 1); x.splice(x.indexOf(t), 1); } }
  for (const t of [...x]) {
    if (!'nb'.includes(t)) continue;
    const k = y.findIndex((v) => 'nb'.includes(v));
    if (k >= 0) { y.splice(k, 1); x.splice(x.indexOf(t), 1); }
  }
  return [x, y];
}

function tradeName(caps) {
  const kinds = [...new Set(caps.filter((t) => t !== 'p'))];
  if (kinds.length === 1) return `${word(kinds[0])}s`;
  return 'pieces';
}

function captureGroup(steps, i, j, recapture = null) {
  const by = steps[i].side;
  const gained = [], lost = [];
  if (recapture) lost.push(recapture.piece);
  for (let k = i; k <= j; k++) (steps[k].side === by ? gained : lost).push(steps[k].f.captured);
  const last = steps[j];
  if (!last.f.mate && j === steps.length - 1) {
    const toMove = sideOf(last.fen);
    const gain = see(mapOf(last.fen), last.to, toMove);
    if (gain > 0) {
      const victim = mapOf(last.fen).get(last.to);
      if (victim) (toMove === by ? gained : lost).push(roleOf(victim));
    }
  }
  const sum = (xs) => xs.reduce((a, t) => a + (VALUE[t] || 0), 0);
  return { by, gained, lost, delta: sum(gained) - sum(lost) };
}

export function narrateLine(fen, ucis, { replay, info, score = null, max = 10, side = sideOf(fen), prev = null } = {}) {
  const moves = replay(fen, (ucis || []).slice(0, max));
  if (!moves.length) return null;
  let recapture = null;
  if (prev?.fen && prev.u) {
    const pm = mapOf(prev.fen);
    const victim = pm.get(prev.u.slice(2, 4));
    const pmove = victim && colorOf(victim) !== sideOf(prev.fen) ? replay(prev.fen, [prev.u])[0] : null;
    if (pmove && moves[0].u.slice(2, 4) === prev.u.slice(2, 4) && /x/.test(moves[0].s)) recapture = { to: prev.u.slice(2, 4), piece: roleOf(victim), move: pmove, fen: prev.fen };
  }
  const start = recapture ? balance(prev.fen, side) : balance(fen, side);
  const steps = [];
  let at = fen;
  for (const m of moves) {
    const inf = info(m.fen);
    const f = moveFacts(at, m.u, m.fen, inf);
    steps.push({ ...m, from: m.u.slice(0, 2), to: m.u.slice(2, 4), before: at, side: sideOf(at), f, label: moveLabel(at, m.s), net: balance(m.fen, side) - start });
    at = m.fen;
  }
  const beats = [];
  const seq = (i, j) => sanLine(steps[i].before, steps.slice(i, j + 1));
  let i = 0;
  while (i < steps.length) {
    const s = steps[i];
    if (!s.f) { i++; continue; }
    if (s.f.mate) {
      const pattern = mateName(s.fen);
      beats.push({ k: i, w: 100, text: `${s.label} is checkmate${pattern ? ` (${pattern.name})` : ''}` });
      break;
    }
    if (s.f.captured) {
      let j = i;
      while (j + 1 < steps.length && steps[j + 1].f?.captured && !steps[j + 1].f.mate) j++;
      if (i === 0 && recapture && j === 0 && Math.abs(VALUE[recapture.piece] - VALUE[s.f.captured]) < 1) {
        beats.push({ k: i, w: 26, text: `${s.label} takes back on ${s.to}` });
        i = j + 1;
        continue;
      }
      const ctx = i === 0 ? recapture : null;
      const g = captureGroup(steps, i, j, ctx);
      const who = colorName(g.by);
      const lead = ctx ? `after ${sanLine(ctx.fen, [ctx.move, ...steps.slice(0, j + 1)])}, ${who}` : j > i ? `${seq(i, j)}: ${who}` : `${s.label}`;
      const extra = s.f.fork.length >= 2 ? `forks ${forkWords(s.f.fork)} and ` : '';
      const check = j === i && s.f.check ? ' with check' : '';
      const [won, gave] = cancel(g.gained, g.lost);
      const exch = won.length === 1 && won[0] === 'r' && gave.length === 1 && 'nb'.includes(gave[0]);
      const d = g.delta;
      if (!gave.length && won.length) beats.push({ k: i, d, w: 50 + d * 3, text: `${lead} ${extra}wins ${piecesWords(won)}${check}` });
      else if (exch) beats.push({ k: i, d, w: 56, text: `${lead} ${extra}wins the exchange` });
      else if (d >= 1) beats.push({ k: i, d, w: 50 + d * 3, text: `${lead} ${extra}wins ${piecesWords(won)} for ${piecesWords(gave)}` });
      else if (d <= -1) beats.push({ k: i, d, w: 50 - d * 3, text: `${lead} gives up ${piecesWords(gave)}${won.length ? ` for ${piecesWords(won)}` : ''}` });
      else if (g.gained.includes('q') && g.lost.includes('q')) beats.push({ k: i, w: 35, text: `${lead} trades queens` });
      else if (won.length || gave.length) beats.push({ k: i, w: 18, text: `${lead} gives ${piecesWords(gave)} for ${piecesWords(won)}` });
      else if (g.gained.some((t) => t !== 'p')) {
        const a = g.gained.filter((t) => t !== 'p').sort().join(), b = g.lost.filter((t) => t !== 'p').sort().join();
        beats.push({ k: i, w: 12, text: a === b ? `${lead} trades ${tradeName(g.gained)}` : `${lead} gives ${piecesWords(g.lost.filter((t) => t !== 'p'))} for ${piecesWords(g.gained.filter((t) => t !== 'p'))}` });
      }
      i = j + 1;
      continue;
    }
    const bits = factPhrases(s.f, { limit: 2, quiet: false });
    const offered = s.f.leaves.find((h) => h.sq === s.to && VALUE[h.piece] >= 3);
    if (s.f.promo) beats.push({ k: i, w: 80, text: `${s.label} ${andList(bits)}` });
    else if (s.f.fork.length >= 2) beats.push({ k: i, w: 70, text: `${s.label} forks ${forkWords(s.f.fork)}` });
    else if (offered) beats.push({ k: i, w: 58, text: `${s.label} offers the ${word(s.f.piece)}${s.f.check ? ' with check' : ''}` });
    else if (s.f.discovered.length) beats.push({ k: i, w: 60, text: `${s.label} ${bits[0] || 'opens a line'}` });
    else if (s.f.pins.length && s.f.pins[0].piece !== 'p' && (s.f.pins[0].to === 'k' || s.f.pins[0].to === 'q')) beats.push({ k: i, w: 48, text: `${s.label} pins the ${word(s.f.pins[0].piece)} on ${s.f.pins[0].pinned} to the ${word(s.f.pins[0].to)}` });
    else if (s.f.skewers.length) beats.push({ k: i, w: 52, text: `${s.label} ${bits[0]}` });
    else if (s.f.check) {
      let j = i;
      while (j + 2 < steps.length && steps[j + 2].f?.check && !steps[j + 2].f.captured && steps[j + 2].side === s.side) j += 2;
      beats.push({ k: i, w: j > i ? 34 : 22, text: j > i ? `${s.label} starts a run of checks` : `${s.label} gives check` });
      i = j + 1;
      continue;
    } else if (s.f.passed && (rankOf(s.to) >= 5 && s.side === 'w' || rankOf(s.to) <= 2 && s.side === 'b')) beats.push({ k: i, w: 40, text: `${s.label} pushes the passed pawn to ${s.to}` });
    else if (i === 0 && bits.length) beats.push({ k: i, w: 20, text: `${s.label} ${andList(bits)}` });
    else if (s.f.castle) beats.push({ k: i, w: 8, text: `${s.label} castles` });
    i++;
  }
  const end = steps[steps.length - 1];
  const net = settle(steps, side);
  const mated = !!end.f?.mate;
  const gainedAll = [], lostAll = [];
  if (recapture) (steps[0].side === side ? lostAll : gainedAll).push(recapture.piece);
  for (const st of steps) if (st.f?.captured) (st.side === side ? gainedAll : lostAll).push(st.f.captured);
  if (end.f?.captured && !mated) {
    const toMove = sideOf(end.fen);
    if (see(mapOf(end.fen), end.to, toMove) > 0) {
      const victim = mapOf(end.fen).get(end.to);
      if (victim) (toMove === side ? gainedAll : lostAll).push(roleOf(victim));
    }
  }
  const mat = beats.filter((b) => b.d).slice(0, 3);
  const rest = beats.filter((b) => !b.d).sort((a, b) => b.w - a.w).slice(0, Math.max(1, 4 - mat.length));
  const pick = [...mat, ...rest].sort((a, b) => a.k - b.k).slice(0, 4);
  const routes = pieceRoutes(steps);
  const plan = !pick.some((b) => b.w >= 30) && routes.length ? routes[0] : null;
  if (!pick.length && !plan) pick.push({ k: 0, w: 1, text: `${steps[0].label} is a quiet move` });
  const ev = score && !mated ? evalWords(score, side) : '';
  let verdict = '';
  if (!mated) {
    const winner = net >= 1 ? side : net <= -1 ? other(side) : null;
    const leader = score ? (score.mate != null ? (score.mate > 0 ? side : other(side)) : Math.abs(score.cp ?? 0) >= 40 ? ((score.cp ?? 0) > 0 ? side : other(side)) : null) : null;
    if (winner) {
      const [a, b] = winner === side ? cancel(gainedAll, lostAll) : cancel(lostAll, gainedAll);
      const sumOf = (xs) => xs.reduce((t, x) => t + (VALUE[x] || 0), 0);
      const exact = sumOf(a) - sumOf(b) === Math.abs(net);
      const exch = a.length === 1 && a[0] === 'r' && b.length === 1 && 'nb'.includes(b[0]);
      const what = !exact || !a.length ? materialWords(Math.abs(net)) : exch ? 'the exchange' : b.length ? `${piecesWords(a)} for ${piecesWords(b)}` : piecesWords(a);
      verdict = `in all, ${colorName(winner)} wins ${what}`;
      if (ev) verdict += leader === winner ? ` and ${ev.replace(colorName(winner) + ' ', '')}` : leader ? `, but ${ev}` : `, and ${ev}`;
    } else verdict = ev ? `the material stays level, and ${ev}` : 'the material stays level';
  }
  const already = new Set(mated ? [] : positionNotes(fen).map((n) => n.text));
  const later = mated ? [] : positionNotes(end.fen).filter((n) => n.w >= 25 && !already.has(n.text) && !/hanging|can be won| up$|level/.test(n.text)).slice(0, 2).map((n) => n.text);
  const endText = later.length && steps.length >= 4 ? ` At the end of the line, ${later.length === 2 && later.some((t) => t.includes(',')) ? `${later[0]}; and ${later[1]}` : andList(later)}.` : '';
  return { moves, steps, beats: pick, plan, net, mated, verdict, ev, score, side, later, text: lineSentence(pick, plan, verdict, score, side, mated) + endText };
}

function pieceRoutes(steps) {
  const at = new Map();
  const out = [];
  for (const s of steps) {
    if (!s.f || s.f.castle) continue;
    const id = at.get(s.from) || { side: s.side, piece: s.f.piece, path: [s.from] };
    at.delete(s.from);
    id.path.push(s.to);
    at.set(s.to, id);
  }
  for (const r of at.values()) if (r.path.length >= 3 && r.piece !== 'p' && r.piece !== 'k') out.push(`${colorName(r.side)}'s ${word(r.piece)} heads for ${r.path[r.path.length - 1]} by way of ${r.path.slice(1, -1).join(' and ')}`);
  return out;
}

function lineSentence(beats, plan, verdict, score, side, mated) {
  const parts = beats.map((b) => cap(b.text) + '.');
  if (plan) parts.push(cap(plan) + '.');
  if (mated) return parts.join(' ');
  if (verdict) parts.push(cap(verdict) + (score ? ` (${scoreText(score, side)})` : '') + '.');
  return parts.join(' ');
}

export function positionNotes(fen) {
  const map = mapOf(fen);
  const notes = [];
  const add = (w, side, text) => notes.push({ w, side, text });
  const mat = balance(fen, 'w');
  if (mat >= 1) add(50, 'w', `White is ${materialWords(mat)} up`);
  else if (mat <= -1) add(50, 'b', `Black is ${materialWords(-mat)} up`);
  else add(5, null, 'Material is level');
  for (const c of ['w', 'b']) {
    const hang = hanging(map, c).filter((h) => h.loss >= 1).sort((a, b) => b.loss - a.loss);
    if (hang.length) {
      const h = hang[0];
      const how = h.loss >= VALUE[h.piece] ? 'is hanging' : `can be won for ${materialWords(VALUE[h.piece] - h.loss) === 'a pawn' && VALUE[h.piece] - h.loss === 1 ? 'a pawn' : 'less than it is worth'}`;
      add(70 + h.loss, c, `${colorName(c)}'s ${word(h.piece)} on ${h.sq} ${how}${hang.length > 1 ? `, and ${hang.length - 1} more of ${colorName(c)}'s pieces ${hang.length > 2 ? 'are' : 'is'} loose` : ''}`);
    }
    const k = kingSquare(map, c);
    if (k) {
      const files = pawnFiles(map, c);
      const centre = fileOf(k) >= 3 && fileOf(k) <= 4;
      const queens = [...map.values()].some((p) => p === (c === 'w' ? 'q' : 'Q'));
      const castled = rankOf(k) === backRank(c) && (fileOf(k) >= 6 || fileOf(k) <= 2);
      const opp = other(c);
      let near = 0;
      for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
        const s = squareAt(fileOf(k) + df, rankOf(k) + dr);
        if (s && attackers(map, s, opp).length) near++;
      }
      if (centre && queens && files[3] + files[4] < 2 && +(fen.split(' ')[5] || 1) >= 8) add(40, c, `${colorName(c)}'s king is still in the centre with the central files opening`);
      else if (near >= 4) add(42, c, `${colorName(c)}'s king is under pressure, with ${near} of the squares around it attacked`);
      else if (castled) {
        const shield = [-1, 0, 1].map((d) => squareAt(fileOf(k) + d, rankOf(k) + forward(c))).filter((s) => s && map.get(s) === (c === 'w' ? 'P' : 'p')).length;
        if (shield <= 1 && queens) add(30, c, `${colorName(c)}'s king has few pawns in front of it`);
      }
    }
    const pf = pawnFiles(map, c);
    const passed = [];
    for (const [s, p] of map) if (p === (c === 'w' ? 'P' : 'p') && isPassed(map, s, c)) passed.push(s);
    if (passed.length) {
      const far = passed.sort((a, b) => (rankOf(b) - rankOf(a)) * forward(c))[0];
      add(25 + Math.abs(rankOf(far) - (c === 'w' ? 1 : 6)) * 3, c, `${colorName(c)} has a passed pawn on ${far}`);
    }
    const doubled = pf.map((n, f) => (n >= 2 ? FILES[f] : null)).filter(Boolean);
    if (doubled.length) add(8, c, `${colorName(c)} has doubled pawns on the ${andList(doubled.map((x) => x + '-file'))}`);
    const isolated = pf.map((n, f) => (n && !(pf[f - 1] || 0) && !(pf[f + 1] || 0) ? FILES[f] : null)).filter(Boolean);
    if (isolated.length) add(9, c, `${colorName(c)} has an isolated ${isolated.length === 1 ? `pawn on the ${isolated[0]}-file` : `pawn on each of the ${andList(isolated)}-files`}`);
    const bishops = [...map.values()].filter((p) => p === (c === 'w' ? 'B' : 'b')).length;
    const theirs = [...map.values()].filter((p) => p === (c === 'w' ? 'b' : 'B')).length;
    if (bishops === 2 && theirs < 2) add(12, c, `${colorName(c)} has the bishop pair`);
    const undeveloped = [...map].filter(([s, p]) => colorOf(p) === c && 'nb'.includes(roleOf(p)) && rankOf(s) === backRank(c)).length;
    if (+(fen.split(' ')[5] || 1) <= 15 && undeveloped >= 2) add(15, c, `${colorName(c)} still has ${undeveloped} minor pieces at home`);
    const ps = pinsAndSkewers(map, other(c)).pins.filter((x) => (x.to === 'k' || x.to === 'q') && x.piece !== 'p');
    if (ps.length) add(35, c, `${colorName(c)}'s ${word(ps[0].piece)} on ${ps[0].pinned} is pinned to the ${word(ps[0].to)}`);
  }
  return notes.sort((a, b) => b.w - a.w);
}

export function compareOptions(lines, sans, side) {
  const pct = (x) => `${Math.round(x)}%`;
  const ok = lines.map((l, n) => ({ w: winPercent(l.score), san: sans[n] })).filter((x) => x.san);
  if (ok.length < 2) return '';
  const mover = colorName(side);
  const [a, b, c] = ok;
  const gap = a.w - b.w, spread = c ? a.w - c.w : null;
  const trio = c ? `${a.san}, ${b.san} and ${c.san}` : `${a.san} and ${b.san}`;
  if (gap >= 20) {
    if (a.w >= 75) return `Only ${a.san} keeps ${mover} winning: the next best, ${b.san}, would drop ${mover}'s chances from ${pct(a.w)} to ${pct(b.w)}.`;
    if (a.w < 30) return `${a.san} is the most stubborn try: after ${b.san}, the next best, ${mover}'s chances would fall from ${pct(a.w)} to ${pct(b.w)}.`;
    return `Only ${a.san} holds ${mover}'s position together: the next best, ${b.san}, would drop ${mover}'s chances from ${pct(a.w)} to ${pct(b.w)}.`;
  }
  if (gap >= 8) return `${a.san} is clearly the best try; ${b.san} is a step down (${pct(a.w)} against ${pct(b.w)}).`;
  if (spread == null || spread < 5) {
    if (a.w < 30) return `${trio} come to much the same thing: none of them gets ${mover} out of trouble (about ${pct(a.w)}).`;
    if (a.w >= 75) return `${mover} has several ways to keep the advantage: ${trio} are all within a few points of each other.`;
    return `${mover} has several good moves here: ${trio} are all within a few points of each other.`;
  }
  if (c && a.w - c.w >= 15) return `${a.san} and ${b.san} are about as good as each other; ${c.san} is clearly worse (${pct(c.w)}).`;
  return `${a.san} and ${b.san} are about as good as each other.`;
}
