//! Precomputed move-distance tables that respect permanent obstacles.

use shakmaty::{attacks, Bitboard, Color, Role, Square};

pub const INF: u8 = 100;

/// Index of a non-pawn role in the distance table.
#[inline]
pub fn ridx(r: Role) -> usize {
    match r {
        Role::Knight => 0,
        Role::Bishop => 1,
        Role::Rook => 2,
        Role::Queen => 3,
        Role::King => 4,
        Role::Pawn => 5,
    }
}

pub struct Tables {
    /// Squares holding pieces that never move between start and target (impassable for everyone).
    pub fixed: Bitboard,
    dist: Vec<u8>,  // 5 * 64 * 64
    pdist: Vec<u8>, // 2 * 64 * 64
    promo: Vec<u8>, // 2 * 4 * 64 * 64
    prank: Vec<u8>, // 2 * 3 * 64
}

fn piece_moves(r: usize, sq: Square, fixed: Bitboard) -> Bitboard {
    let bb = match r {
        0 => attacks::knight_attacks(sq),
        1 => attacks::bishop_attacks(sq, fixed),
        2 => attacks::rook_attacks(sq, fixed),
        3 => attacks::queen_attacks(sq, fixed),
        _ => attacks::king_attacks(sq),
    };
    bb & !fixed
}

impl Tables {
    pub fn new(fixed: Bitboard) -> Tables {
        let mut t = Tables {
            fixed,
            dist: vec![INF; 5 * 4096],
            pdist: vec![INF; 2 * 4096],
            promo: vec![INF; 2 * 4 * 4096],
            prank: vec![INF; 2 * 3 * 64],
        };
        let mut queue = [0u8; 64];
        for r in 0..5 {
            for from in 0..64usize {
                let base = r * 4096 + from * 64;
                t.dist[base + from] = 0;
                let (mut head, mut tail) = (0, 1);
                queue[0] = from as u8;
                while head < tail {
                    let s = queue[head] as usize;
                    head += 1;
                    let d = t.dist[base + s];
                    for n in piece_moves(r, Square::new(s as u32), fixed) {
                        let n = n.to_usize();
                        if t.dist[base + n] == INF {
                            t.dist[base + n] = d + 1;
                            queue[tail] = n as u8;
                            tail += 1;
                        }
                    }
                }
            }
        }
        for (c, color) in Color::ALL.into_iter().enumerate() {
            let (dir, start_rank, last_rank): (i32, u32, u32) =
                if c == 0 { (8, 1, 7) } else { (-8, 6, 0) };
            for from in 0..64usize {
                let base = c * 4096 + from * 64;
                t.pdist[base + from] = 0;
                let fr = (from / 8) as u32;
                if fr == 0 || fr == 7 {
                    continue;
                }
                let (mut head, mut tail) = (0, 1);
                queue[0] = from as u8;
                while head < tail {
                    let s = queue[head] as usize;
                    head += 1;
                    let d = t.pdist[base + s];
                    let sr = (s / 8) as u32;
                    if sr == last_rank {
                        continue;
                    }
                    let mut next = Bitboard::EMPTY;
                    let fwd = (s as i32 + dir) as u32;
                    let fwd_sq = Square::new(fwd);
                    if !fixed.contains(fwd_sq) {
                        next.add(fwd_sq);
                        if sr == start_rank {
                            let f2 = Square::new((s as i32 + 2 * dir) as u32);
                            if !fixed.contains(f2) {
                                next.add(f2);
                            }
                        }
                    }
                    next |= attacks::pawn_attacks(color, Square::new(s as u32)) & !fixed;
                    for n in next {
                        let n = n.to_usize();
                        if t.pdist[base + n] == INF {
                            t.pdist[base + n] = d + 1;
                            queue[tail] = n as u8;
                            tail += 1;
                        }
                    }
                }
            }
        }
        for c in 0..2usize {
            let last = if c == 0 { 7 } else { 0 };
            for from in 0..64usize {
                for f in 0..8usize {
                    let s = last * 8 + f;
                    let pd = t.pdist[c * 4096 + from * 64 + s];
                    if pd >= INF {
                        continue;
                    }
                    let light = Square::new(s as u32).is_light();
                    let pr = c * 192 + from;
                    t.prank[pr] = t.prank[pr].min(pd);
                    let k = pr + if light { 64 } else { 128 };
                    t.prank[k] = t.prank[k].min(pd);
                    for r in 0..4usize {
                        for to in 0..64usize {
                            let d = t.dist[r * 4096 + s * 64 + to];
                            if d < INF {
                                let i = ((c * 4 + r) * 64 + from) * 64 + to;
                                let v = (pd + d).min(INF);
                                if v < t.promo[i] {
                                    t.promo[i] = v;
                                }
                            }
                        }
                    }
                }
            }
        }
        t
    }

    /// Moves for a non-pawn piece (role index via `ridx`) from -> to.
    #[inline]
    pub fn dist(&self, r: usize, from: Square, to: Square) -> u8 {
        self.dist[r * 4096 + from.to_usize() * 64 + to.to_usize()]
    }

    /// Moves for a pawn of colour index `c` (pushes, double steps and captures).
    #[inline]
    pub fn pdist(&self, c: usize, from: Square, to: Square) -> u8 {
        self.pdist[c * 4096 + from.to_usize() * 64 + to.to_usize()]
    }

    /// Moves for a pawn to promote to role `r` (index 0..4 = N,B,R,Q) and then reach `to`.
    #[inline]
    pub fn promo(&self, c: usize, r: usize, from: Square, to: Square) -> u8 {
        self.promo[((c * 4 + r) * 64 + from.to_usize()) * 64 + to.to_usize()]
    }

    /// Moves for a pawn to promote at all (kind 0 = anywhere, 1 = on a light square, 2 = dark).
    #[inline]
    pub fn prank(&self, c: usize, kind: usize, from: Square) -> u8 {
        self.prank[c * 192 + kind * 64 + from.to_usize()]
    }
}
