//! Admissible lower bound on the plies needed to reach the target.
//!
//! For each colour we solve an assignment problem: every target piece must be "the same physical
//! piece" as one of the current pieces of that colour. Costs are move counts on a board that only
//! contains the permanent obstacles (pieces that provably never move). Promotions, castling
//! (king + rook in one move), lost castling rights and required captures are accounted for.
//! The two per-colour move counts are combined into a ply count using side-to-move parity.

use shakmaty::{Bitboard, Board, Castles, CastlingSide, Chess, Color, Piece, Position, Role, Square};

use crate::hungarian::{self, BIG, MAXN};
use crate::spec::{ci, rook_home, Slot, Target};
use crate::tables::{ridx, Tables, INF};

pub const PINF: u32 = 10_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Col {
    Exact(Role, Square),
    Slot(Slot),
}

#[derive(Clone, Copy, Debug)]
enum Variant {
    Normal,
    KingMoves,
    KingStays(Bitboard),
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Need {
    /// Moves needed to bring this side's pieces to their target squares.
    pub assign: u32,
    /// Captures this side still has to make.
    pub cap: u32,
}

impl Need {
    #[inline]
    pub fn moves(self) -> u32 {
        self.assign.max(self.cap)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Eval {
    pub w: Need,
    pub b: Need,
    /// Lower bound on plies (PINF = impossible).
    pub plies: u32,
}

impl Eval {
    /// A finer-grained (not admissible) measure of remaining work, used to rank beam nodes.
    #[inline]
    pub fn work(&self) -> u32 {
        self.w.assign + self.b.assign + self.w.cap + self.b.cap
    }
}

pub struct Heur {
    pub tables: Tables,
    cols: [Vec<Col>; 2],
    king_col: [bool; 2],
    n_target: [i32; 2],
    n_wild: i32,
    tgt_castle: Option<Bitboard>,
    pub tgt_turn: Option<Color>,
    cache_keys: Vec<u64>,
    cache_vals: Vec<u8>,
    zob: Vec<u64>,
    pub misses: u64,
}

pub fn splitmix(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = x;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

const CACHE_BITS: u32 = 18;

impl Heur {
    pub fn new(tgt: &Target, fixed: Bitboard) -> Heur {
        let mut cols: [Vec<Col>; 2] = [Vec::new(), Vec::new()];
        let mut king_col = [false; 2];
        for c in 0..2 {
            for &(r, s) in &tgt.exact[c] {
                if r == Role::King {
                    king_col[c] = true;
                }
                cols[c].push(Col::Exact(r, s));
            }
            for &sl in &tgt.slots[c] {
                cols[c].push(Col::Slot(sl));
            }
        }
        let zob = (0..(2 * 6 * 64 + 8) as u64).map(|i| splitmix(i * 7919 + 13)).collect();
        Heur {
            tables: Tables::new(fixed),
            n_target: [tgt.count(Color::White) as i32, tgt.count(Color::Black) as i32],
            n_wild: tgt.wild.count() as i32,
            cols,
            king_col,
            tgt_castle: tgt.castling,
            tgt_turn: tgt.turn,
            cache_keys: vec![0; 1 << CACHE_BITS],
            cache_vals: vec![0; 1 << CACHE_BITS],
            zob,
            misses: 0,
        }
    }

    /// Minimal plies given per-side move needs and side to move.
    #[inline]
    pub fn plies(&self, w: u32, b: u32, turn: Color) -> u32 {
        plies_for(w, b, turn, self.tgt_turn)
    }

    pub fn eval(&mut self, pos: &Chess) -> Eval {
        let w = self.need(pos, Color::White);
        let b = self.need(pos, Color::Black);
        let plies = if w.assign >= INF as u32 || b.assign >= INF as u32 {
            PINF
        } else {
            self.plies(w.moves(), b.moves(), pos.turn())
        };
        Eval { w, b, plies }
    }

    #[inline]
    pub fn lb(&mut self, pos: &Chess) -> u32 {
        self.eval(pos).plies
    }

    pub fn need(&mut self, pos: &Chess, color: Color) -> Need {
        let b = pos.board();
        let assign = self.assign_cached(b, pos.castles(), color) as u32;
        let opp_now = b.by_color(!color).count() as i32;
        let cap = (opp_now - self.n_target[ci(!color)] - self.n_wild).max(0) as u32;
        Need { assign, cap }
    }

    fn config_key(&self, b: &Board, castles: &Castles, color: Color) -> u64 {
        let c = ci(color);
        let mut k = self.zob[2 * 6 * 64 + c];
        for (ri, role) in Role::ALL.into_iter().enumerate() {
            for sq in b.by_piece(Piece { color, role }) {
                k ^= self.zob[(c * 6 + ri) * 64 + sq.to_usize()];
            }
        }
        if castles.has(color, CastlingSide::KingSide) {
            k ^= self.zob[2 * 6 * 64 + 2 + c * 2];
        }
        if castles.has(color, CastlingSide::QueenSide) {
            k ^= self.zob[2 * 6 * 64 + 3 + c * 2];
        }
        k | 1
    }

    fn assign_cached(&mut self, b: &Board, castles: &Castles, color: Color) -> u8 {
        let key = self.config_key(b, castles, color);
        let slot = (key >> (64 - CACHE_BITS)) as usize;
        if self.cache_keys[slot] == key {
            return self.cache_vals[slot];
        }
        self.misses += 1;
        let v = self.compute_assign(b, castles, color);
        self.cache_keys[slot] = key;
        self.cache_vals[slot] = v;
        v
    }

    /// Uncached assignment cost for one colour (INF = impossible).
    pub fn compute_assign(&self, b: &Board, castles: &Castles, color: Color) -> u8 {
        let c = ci(color);
        let n = b.by_color(color).count();
        if n < self.cols[c].len() || n >= MAXN {
            return INF;
        }
        let has_k = castles.has(color, CastlingSide::KingSide);
        let has_q = castles.has(color, CastlingSide::QueenSide);
        let mut lost = Bitboard::EMPTY;
        if let Some(tc) = self.tgt_castle {
            for (side, has) in [(CastlingSide::KingSide, has_k), (CastlingSide::QueenSide, has_q)] {
                let rs = rook_home(color, side);
                let want = tc.contains(rs);
                if want && !has {
                    return INF; // castling rights can't be regained
                }
                if has && !want {
                    lost.add(rs);
                }
            }
        }
        if lost.is_empty() {
            self.assign_variant(b, color, (has_k, has_q), Variant::Normal)
        } else {
            let a = self.assign_variant(b, color, (has_k, has_q), Variant::KingMoves);
            let s = self.assign_variant(b, color, (false, false), Variant::KingStays(lost));
            a.min(s)
        }
    }

    /// Target columns of a colour.
    pub fn cols(&self, color: Color) -> &[Col] {
        &self.cols[ci(color)]
    }

    /// Cost of moving one piece to one target column (castling rights `ct` = (kingside, queenside)).
    pub fn piece_cost(&self, color: Color, role: Role, from: Square, col: Col, ct: (bool, bool)) -> u8 {
        self.cost(color, role, from, col, ct, Variant::Normal)
    }

    fn fill(
        &self,
        rows: &[(Role, Square)],
        color: Color,
        ct: (bool, bool),
        var: Variant,
        a: &mut [i32],
    ) {
        let c = ci(color);
        let n = rows.len();
        let m = self.cols[c].len();
        for (i, &(role, from)) in rows.iter().enumerate() {
            for j in 0..m {
                let v = self.cost(color, role, from, self.cols[c][j], ct, var);
                a[i * n + j] = if v >= INF { BIG } else { v as i32 };
            }
            for j in m..n {
                a[i * n + j] = if role == Role::King && self.king_col[c] { BIG } else { 0 };
            }
        }
    }

    fn assign_variant(&self, b: &Board, color: Color, ct: (bool, bool), var: Variant) -> u8 {
        let mut rows = [(Role::Pawn, Square::A1); MAXN];
        let mut n = 0;
        for role in Role::ALL {
            for sq in b.by_piece(Piece { color, role }) {
                rows[n] = (role, sq);
                n += 1;
            }
        }
        let mut a = [0i32; MAXN * MAXN];
        self.fill(&rows[..n], color, ct, var, &mut a);
        let (total, _) = hungarian::solve(n, &a[..n * n]);
        if total >= BIG {
            INF
        } else {
            (total as u32).min(INF as u32 - 1) as u8
        }
    }

    #[inline]
    fn cost(&self, color: Color, role: Role, from: Square, col: Col, ct: (bool, bool), var: Variant) -> u8 {
        let t = &self.tables;
        let c = ci(color);
        if t.fixed.contains(from) {
            return match col {
                Col::Exact(r, to) if r == role && to == from => 0,
                Col::Slot(sl) if role != Role::Pawn && sl.accepts(role, from) => 0,
                _ => INF,
            };
        }
        match col {
            Col::Exact(Role::King, to) => {
                if role != Role::King {
                    return INF;
                }
                match var {
                    Variant::KingStays(_) => {
                        if from == to {
                            0
                        } else {
                            INF
                        }
                    }
                    Variant::KingMoves if from == to => {
                        // Out and back again: at least 2 king moves.
                        let mut best = INF;
                        for n in shakmaty::attacks::king_attacks(from) & !t.fixed {
                            best = best.min(1 + t.dist(4, n, to));
                        }
                        best.max(2)
                    }
                    _ => self.king_dist(color, from, to, ct),
                }
            }
            Col::Exact(Role::Pawn, to) => {
                if role == Role::Pawn {
                    t.pdist(c, from, to)
                } else {
                    INF
                }
            }
            Col::Exact(r, to) => {
                if role == r {
                    if role == Role::Rook {
                        if let Variant::KingStays(lost) = var {
                            if from == to && lost.contains(from) {
                                return 2;
                            }
                        }
                        // Castling carries the rook along for free.
                        if ct.0
                            && from == rook_home(color, CastlingSide::KingSide)
                            && to == CastlingSide::KingSide.rook_to(color)
                        {
                            return 0;
                        }
                        if ct.1
                            && from == rook_home(color, CastlingSide::QueenSide)
                            && to == CastlingSide::QueenSide.rook_to(color)
                        {
                            return 0;
                        }
                    }
                    t.dist(ridx(r), from, to)
                } else if role == Role::Pawn {
                    t.promo(c, ridx(r), from, to)
                } else {
                    INF
                }
            }
            Col::Slot(sl) => {
                if role == Role::Pawn {
                    let kind = match sl {
                        Slot::BishopLight => 1,
                        Slot::BishopDark => 2,
                        _ => 0,
                    };
                    t.prank(c, kind, from)
                } else if sl.accepts(role, from) {
                    if let (Role::Rook, Variant::KingStays(lost)) = (role, var) {
                        if lost.contains(from) {
                            return 2;
                        }
                    }
                    0
                } else {
                    INF
                }
            }
        }
    }

    fn king_dist(&self, color: Color, from: Square, to: Square, ct: (bool, bool)) -> u8 {
        let t = &self.tables;
        let mut d = t.dist(4, from, to);
        if ct.0 {
            let g = CastlingSide::KingSide.king_to(color);
            if !t.fixed.contains(g) {
                d = d.min(1 + t.dist(4, g, to));
            }
        }
        if ct.1 {
            let q = CastlingSide::QueenSide.king_to(color);
            if !t.fixed.contains(q) {
                d = d.min(1 + t.dist(4, q, to));
            }
        }
        d
    }
}

/// Minimal plies so that White gets >= w moves and Black >= b moves, starting with `turn`,
/// ending with `target_turn` to move (None = either).
pub fn plies_for(w: u32, b: u32, turn: Color, target_turn: Option<Color>) -> u32 {
    let (first, second) = if turn == Color::White { (w, b) } else { (b, w) };
    let even = 2 * first.max(second);
    let odd = 2 * first.saturating_sub(1).max(second) + 1;
    match target_turn {
        None => even.min(odd),
        Some(t) if t == turn => even,
        Some(_) => odd,
    }
}
