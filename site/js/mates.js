import { mapOf, attackers, colorOf, other, sideOf } from './chess-util.js';

const FILES = 'abcdefgh';
const at = (f, r) => (f >= 0 && f < 8 && r >= 0 && r < 8 ? FILES[f] + (r + 1) : null);
const fr = (s) => [s.charCodeAt(0) - 97, s.charCodeAt(1) - 49];

export const MATES = {
  fools: { name: "Fool's mate", phrase: "Fool's mate", theme: null, about: 'The quickest mate there is: the f- and g-pawns have moved, and the queen mates down the diagonal they opened.' },
  scholars: { name: "Scholar's mate", phrase: "the Scholar's mate", theme: null, about: 'An early queen and bishop gang up on f7 (or f2), the square only the king defends.' },
  smothered: { name: 'Smothered mate', phrase: 'a smothered mate', theme: 'smotheredMate', about: 'A knight mates a king that its own pieces have boxed in.' },
  corner: { name: 'Corner mate', phrase: 'a corner mate', theme: 'cornerMate', about: 'A rook or queen shuts the king in near the corner and a knight gives the mate.' },
  arabian: { name: 'Arabian mate', phrase: 'an Arabian mate', theme: 'arabianMate', about: 'A rook mates a cornered king from the next square, guarded by a knight that also covers the last escape.' },
  hook: { name: 'Hook mate', phrase: 'a hook mate', theme: 'hookMate', about: 'A rook mates from the next square, guarded by a knight, which a pawn guards in turn.' },
  opera: { name: 'Opera mate', phrase: 'an opera mate', theme: 'operaMate', about: "A rook mates from the next square, guarded by a bishop, as in Morphy's famous game at the opera." },
  anastasia: { name: "Anastasia's mate", phrase: "Anastasia's mate", theme: 'anastasiaMate', about: 'A knight and a rook or queen trap the king on the edge of the board, behind one of its own pieces.' },
  dovetail: { name: 'Dovetail mate', phrase: 'a dovetail mate', theme: 'dovetailMate', about: 'A guarded queen mates diagonally next to the king, whose last two escapes are blocked by its own pieces.' },
  swallowsTail: { name: "Swallow's tail mate", phrase: "a swallow's tail mate", theme: 'swallowstailMate', about: "A guarded queen mates right in front of the king, whose two escapes behind it are blocked by its own pieces." },
  epaulette: { name: 'Epaulette mate', phrase: 'an epaulette mate', theme: 'epauletteMate', about: "The king's own pieces on either side of it, like epaulettes, leave it nowhere to go when the queen checks from two squares away." },
  damiano: { name: "Damiano's mate", phrase: "Damiano's mate", theme: null, about: 'A queen mates diagonally next to the king, guarded by a pawn.' },
  lolli: { name: "Lolli's mate", phrase: "Lolli's mate", theme: null, about: 'A queen mates right next to the king, guarded by a pawn.' },
  boden: { name: "Boden's mate", phrase: "Boden's mate", theme: 'bodenMate', about: 'Two bishops on criss-crossing diagonals mate a king hemmed in by its own pieces.' },
  doubleBishop: { name: 'Double bishop mate', phrase: 'a double bishop mate', theme: 'doubleBishopMate', about: 'Two bishops on neighbouring diagonals mate a king hemmed in by its own pieces.' },
  morphy: { name: "Morphy's mate", phrase: "Morphy's mate", theme: 'morphysMate', about: 'A bishop gives the mate while a rook takes away the escape squares, classically against a king in the corner.' },
  pillsbury: { name: "Pillsbury's mate", phrase: "Pillsbury's mate", theme: 'pillsburysMate', about: 'A rook gives the mate while a bishop takes away the escape squares.' },
  killBox: { name: 'Kill box mate', phrase: 'a kill box mate', theme: 'killBoxMate', about: 'A rook next to the king, guarded by a queen that covers the rest of the 3 by 3 box around it.' },
  triangle: { name: 'Triangle mate', phrase: 'a triangle mate', theme: 'triangleMate', about: 'Queen and rook on the same line, a square apart, both next to the king: together they form a triangle.' },
  vukovic: { name: 'Vukovic mate', phrase: 'a Vukovic mate', theme: 'vukovicMate', about: 'A guarded rook mates next to the king while a knight takes away its escape squares.' },
  balestra: { name: 'Balestra mate', phrase: 'a Balestra mate', theme: 'balestraMate', about: 'A bishop gives the check from a distance and the queen covers every escape.' },
  greco: { name: "Greco's mate", phrase: "Greco's mate", theme: null, about: 'A rook or queen mates a cornered king along the edge while a bishop takes away its last square.' },
  blindSwine: { name: 'Blind swine mate', phrase: 'a blind swine mate', theme: 'blindSwineMate', about: 'Two rooks side by side, the "blind pigs", mate the king: one checks from the next square and the other guards it.' },
  backRank: { name: 'Back-rank mate', phrase: 'a back-rank mate', theme: 'backRankMate', about: "A rook or queen mates along the back rank, where the king's own pieces keep it in." },
  ladder: { name: 'Ladder mate', phrase: 'a ladder mate', theme: null, about: 'Two heavy pieces on neighbouring lines pin the king to the edge: one checks, the other covers the line in front.' },
  kq: { name: 'King and queen mate', phrase: 'the basic king and queen mate', theme: null, about: 'The queen, helped by its king, mates a lone king on the edge.' },
  kr: { name: 'King and rook mate', phrase: 'the basic king and rook mate', theme: null, about: 'The rook, helped by its king, mates a lone king on the edge.' },
  bn: { name: 'Bishop and knight mate', phrase: 'the bishop and knight mate', theme: null, about: "The hardest basic mate: the lone king is driven into a corner the bishop's colour." },
  bb: { name: 'Two bishops mate', phrase: 'the two bishops mate', theme: null, about: 'Two bishops and their king drive the lone king into a corner.' },
  pawn: { name: 'David and Goliath mate', phrase: 'a David and Goliath mate', theme: null, about: 'A humble pawn gives the final check.' },
};

export function mateName(fen) {
  const map = mapOf(fen);
  const c = sideOf(fen), o = other(c);
  const kSq = [...map].find(([, p]) => p === (c === 'w' ? 'K' : 'k'))?.[0];
  if (!kSq) return null;
  const checkers = attackers(map, kSq, o);
  if (!checkers.length) return null;
  const id = classify(map, fen, c, o, kSq, checkers);
  return id ? { id, ...MATES[id] } : null;
}

function classify(map, fen, c, o, kSq, checkers) {
  const [kf, kr] = fr(kSq);
  const noKing = new Map(map);
  noKing.delete(kSq);
  const type = (s) => map.get(s)?.toLowerCase();
  const own = (s) => { const p = s && map.get(s); return !!p && colorOf(p) === c; };
  const cover = (s) => attackers(noKing, s, o);
  const heavy = (s) => type(s) === 'r' || type(s) === 'q';
  const around = [];
  for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) if (df || dr) { const s = at(kf + df, kr + dr); if (s) around.push(s); }
  const flights = around.filter((s) => !own(s));
  const single = checkers.length === 1;
  const ch = checkers[0];
  const t = type(ch);
  const [cf, cr] = fr(ch);
  const dx = cf - kf, dy = cr - kr;
  const dist = Math.max(Math.abs(dx), Math.abs(dy));
  const orth = dx === 0 || dy === 0;
  const corner = (kf === 0 || kf === 7) && (kr === 0 || kr === 7);
  const back = c === 'w' ? 0 : 7;
  const fullmove = +(fen.split(' ')[5] || 1);
  const moveNo = c === 'w' ? fullmove - 1 : fullmove;
  const guards = single ? cover(ch) : [];
  const pieces = (color) => [...map].filter(([, p]) => colorOf(p) === color);

  const opening = map.size >= 30;
  if (single && t === 'q' && moveNo <= 3 && opening) {
    const pawn = c === 'w' ? 'P' : 'p', rank = c === 'w' ? '2' : '7';
    if (map.get('f' + rank) !== pawn && map.get('g' + rank) !== pawn) return 'fools';
  }
  if (single && t === 'q' && moveNo <= 8 && opening && ch === (c === 'w' ? 'f2' : 'f7') && guards.some((s) => type(s) === 'b')) return 'scholars';

  const edge = kf === 0 || kf === 7 || kr === 0 || kr === 7;
  const byType = (s, kinds) => cover(s).some((d) => kinds.includes(type(d)));
  const near = (s) => Math.max(Math.abs(fr(s)[0] - kf), Math.abs(fr(s)[1] - kr)) <= 2;
  const boxed = () => single && heavy(ch)
    && pieces(o).some(([s, p]) => p.toLowerCase() === 'r' && near(s)) && pieces(o).some(([s, p]) => p.toLowerCase() === 'q' && near(s))
    && flights.filter((s) => s !== ch).every((s) => byType(s, 'rq'));

  if (single && t === 'n') {
    if (around.every(own)) return 'smothered';
    if (edge && flights.some((s) => byType(s, 'rq')) && flights.every((s) => byType(s, 'rqn') || cover(s).length)) return 'corner';
  }

  if (single && t === 'r' && dist === 1 && orth) {
    const knight = guards.find((s) => type(s) === 'n');
    if (knight && corner) return 'arabian';
    if (knight && attackers(noKing, knight, o).some((s) => type(s) === 'p')) return 'hook';
    if (guards.some((s) => type(s) === 'b')) return 'opera';
    if (guards.some((s) => type(s) === 'r' && Math.max(Math.abs(fr(s)[0] - cf), Math.abs(fr(s)[1] - cr)) === 1)) return 'blindSwine';
    if (boxed()) return 'killBox';
    if (guards.some((s) => type(s) !== 'n') && flights.some((s) => byType(s, 'n'))) return 'vukovic';
  }

  if (single && heavy(ch)) {
    const byKnight = (s) => cover(s).some((d) => type(d) === 'n');
    const trapped = (side, ends) => own(side) && ends.filter(Boolean).every((s) => own(s) || byKnight(s)) && ends.some((s) => s && byKnight(s));
    if ((kf === 0 || kf === 7) && cf === kf && kr > 0 && kr < 7) {
      const i = kf === 0 ? 1 : -1;
      if (trapped(at(kf + i, kr), [at(kf + i, kr + 1), at(kf + i, kr - 1)])) return 'anastasia';
    }
  }

  if (single && t === 'q') {
    if (dist === 1 && !orth) {
      const rook = guards.find((s) => type(s) === 'r' && Math.max(Math.abs(fr(s)[0] - kf), Math.abs(fr(s)[1] - kr)) === 1
        && (fr(s)[0] === cf || fr(s)[1] === cr) && Math.max(Math.abs(fr(s)[0] - cf), Math.abs(fr(s)[1] - cr)) === 2);
      if (rook) return 'triangle';
    }
    if (dist === 1 && guards.length && !orth && [at(kf - dx, kr), at(kf, kr - dy)].every(own)) return 'dovetail';
    if (dist === 1 && guards.length && orth) {
      const tails = dx ? [at(kf - dx, kr - 1), at(kf - dx, kr + 1)] : [at(kf - 1, kr - dy), at(kf + 1, kr - dy)];
      if (tails.every(own)) return 'swallowsTail';
    }
    if (boxed()) return 'killBox';
    if (dist === 1 && guards.some((s) => type(s) === 'p')) return orth ? 'lolli' : 'damiano';
  }

  if (single && heavy(ch) && orth && dist >= 2) {
    const shoulders = dx ? [at(kf, kr - 1), at(kf, kr + 1)] : [at(kf - 1, kr), at(kf + 1, kr)];
    if (shoulders.every(own)) return 'epaulette';
  }

  if (single && t === 'b') {
    const bishops = pieces(o).filter(([, p]) => p.toLowerCase() === 'b').map(([s]) => s);
    const helper = bishops.find((s) => s !== ch && flights.some((f) => cover(f).includes(s)));
    if (helper && around.some(own) && flights.every((s) => cover(s).some((d) => type(d) === 'b'))) {
      return (cf - kf) * (fr(helper)[0] - kf) < 0 ? 'boden' : 'doubleBishop';
    }
    if (edge && flights.some((s) => byType(s, 'r'))) return 'morphy';
    if (dist > 1 && flights.length && flights.every((s) => cover(s).some((d) => type(d) === 'q' || d === ch)) && flights.some((s) => cover(s).some((d) => type(d) === 'q'))) return 'balestra';
  }

  if (single && corner && t === 'q' && orth && dist > 1) {
    const inF = kf === 0 ? 1 : -1, inR = kr === 0 ? 1 : -1;
    const side = cf === kf ? at(kf + inF, kr) : at(kf, kr + inR);
    if (cover(side).some((d) => type(d) === 'b') && own(at(kf + inF, kr + inR))) return 'greco';
  }

  if (single && t === 'r' && boxed()) return 'killBox';

  if (kr === back) {
    const up = c === 'w' ? 1 : -1;
    const front = [-1, 0, 1].map((d) => at(kf + d, kr + up)).filter(Boolean);
    if (front.every(own) && checkers.some((s) => fr(s)[1] === kr && heavy(s))) return 'backRank';
  }

  if (single && t === 'r' && flights.some((s) => byType(s, 'b'))) return 'pillsbury';

  if (single && heavy(ch) && orth) {
    const edgeRank = (kr === 0 || kr === 7) && cr === kr;
    const edgeFile = (kf === 0 || kf === 7) && cf === kf;
    if (edgeRank || edgeFile) {
      const inner = flights.filter((s) => (edgeRank ? fr(s)[1] !== kr : fr(s)[0] !== kf));
      const line = (a, b) => (edgeRank ? fr(a)[1] === fr(b)[1] : fr(a)[0] === fr(b)[0]);
      if (inner.length && inner.every((s) => cover(s).some((d) => d !== ch && heavy(d) && line(d, s)))) return 'ladder';
    }
  }

  if (pieces(c).length === 1) {
    const rest = pieces(o).map(([, p]) => p.toLowerCase()).filter((p) => p !== 'k').sort().join('');
    if (rest === 'q') return 'kq';
    if (rest === 'r') return 'kr';
    if (rest === 'bn') return 'bn';
    if (rest === 'bb') return 'bb';
  }

  if (single && t === 'p') return 'pawn';
  return null;
}
