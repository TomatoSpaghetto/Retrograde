use shakmaty::{Bitboard, Board, Chess, Color, Move, Position, Role, Square};

pub fn value(r: Role) -> i32 {
    match r {
        Role::Pawn => 100,
        Role::Knight => 320,
        Role::Bishop => 330,
        Role::Rook => 500,
        Role::Queen => 900,
        Role::King => 20_000,
    }
}

pub fn see_gain(board: &Board, sq: Square, side: Color) -> i32 {
    let Some(target) = board.role_at(sq) else { return 0 };
    let mut occ = board.occupied();
    let mut gain = [0i32; 34];
    let mut d = 0usize;
    gain[0] = value(target);
    let mut side_now = side;
    let mut attacker = least_valuable(board, sq, side_now, occ);
    if attacker.is_none() {
        return 0;
    }
    while let Some((asq, arole)) = attacker {
        d += 1;
        if d >= 33 {
            break;
        }
        gain[d] = value(arole) - gain[d - 1];
        if (-gain[d - 1]).max(gain[d]) < 0 {
            break;
        }
        occ.discard(asq);
        side_now = !side_now;
        attacker = least_valuable(board, sq, side_now, occ);
    }
    while d > 1 {
        d -= 1;
        gain[d - 1] = -(-gain[d - 1]).max(gain[d]);
    }
    gain[0].max(0)
}

fn least_valuable(board: &Board, sq: Square, side: Color, occ: Bitboard) -> Option<(Square, Role)> {
    let att = board.attacks_to(sq, side, occ) & occ;
    if att.is_empty() {
        return None;
    }
    for role in Role::ALL {
        if let Some(s) = (att & board.by_role(role)).first() {
            return Some((s, role));
        }
    }
    None
}

#[rustfmt::skip]
const PST: [[i8; 64]; 7] = [
    [ 0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5,
      0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0 ],
    [ -50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30,
      -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50 ],
    [ -20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10,
      -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20 ],
    [ 0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5,
      -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0 ],
    [ -20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5,
      0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20 ],
    [ -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30,
      -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20 ],
    [ -50,-40,-30,-20,-20,-30,-40,-50, -30,-20,-10,0,0,-10,-20,-30, -30,-10,20,30,30,20,-10,-30, -30,-10,30,40,40,30,-10,-30,
      -30,-10,30,40,40,30,-10,-30, -30,-10,20,30,30,20,-10,-30, -30,-30,0,0,0,0,-30,-30, -50,-30,-30,-30,-30,-30,-30,-50 ],
];

fn pst(role: Role, color: Color, sq: Square, endgame: bool) -> i32 {
    let t = match role {
        Role::Pawn => 0,
        Role::Knight => 1,
        Role::Bishop => 2,
        Role::Rook => 3,
        Role::Queen => 4,
        Role::King => {
            if endgame {
                6
            } else {
                5
            }
        }
    };
    let f = sq.file().to_usize();
    let r = sq.rank().to_usize();
    let idx = match color {
        Color::White => (7 - r) * 8 + f,
        Color::Black => r * 8 + f,
    };
    PST[t][idx] as i32
}

fn non_pawn_material(board: &Board, color: Color) -> i32 {
    let b = board.by_color(color);
    (b & board.knights()).count() as i32 * 320
        + (b & board.bishops()).count() as i32 * 330
        + (b & board.rooks()).count() as i32 * 500
        + (b & board.queens()).count() as i32 * 900
}

#[derive(Clone, Copy, Debug, Default)]
pub struct PlyCtx {
    pub ply: u32,
    pub last: [Option<(Square, Square)>; 2],
    pub last_capture: Option<Square>,
}

impl PlyCtx {
    pub fn after(&self, pos: &Chess, m: Move) -> PlyCtx {
        let c = if pos.turn() == Color::White { 0 } else { 1 };
        let mut n = *self;
        n.ply += 1;
        let from = m.from().unwrap_or(m.to());
        n.last[c] = Some((from, dest(m, pos.turn())));
        n.last_capture = if m.is_capture() { Some(m.to()) } else { None };
        n
    }
}

fn dest(m: Move, color: Color) -> Square {
    match m {
        Move::Castle { king, rook } => {
            let side = if rook.file() > king.file() {
                shakmaty::CastlingSide::KingSide
            } else {
                shakmaty::CastlingSide::QueenSide
            };
            side.king_to(color)
        }
        _ => m.to(),
    }
}

pub fn badness(pos: &Chess, m: Move, child: &Chess, ctx: &PlyCtx) -> f32 {
    let mover = pos.turn();
    let board = pos.board();
    let cb = child.board();
    let mut bad = 0.0f32;
    let to = dest(m, mover);
    let opening = ctx.ply < 20;
    let opp_np = non_pawn_material(board, !mover);
    let endgame = opp_np <= 1300 && non_pawn_material(board, mover) <= 1300;

    let captured = match m {
        Move::EnPassant { .. } => 100,
        _ => m.capture().map(value).unwrap_or(0),
    };
    let promo = m.promotion().map(|r| value(r) - 100).unwrap_or(0);
    let opp_gain = see_gain(cb, to, !mover);
    let net = captured + promo - opp_gain;
    if net < 0 {
        bad += (-net) as f32 / 100.0;
    }

    let mut hang = 0;
    let occ = cb.occupied();
    for sq in cb.by_color(mover) & !Bitboard::from_square(to) & !cb.kings() {
        if (cb.attacks_to(sq, !mover, occ) & occ).any() {
            hang = hang.max(see_gain(cb, sq, !mover));
        }
    }
    bad += hang as f32 / 100.0 * 0.7;

    if let Some(x) = ctx.last_capture {
        if to != x || !m.is_capture() {
            if board.color_at(x) == Some(!mover) && see_gain(board, x, mover) > 0 {
                bad += 0.8;
            }
        }
    }

    let role = m.role();
    match m {
        Move::Castle { .. } => {}
        _ => {
            let from = m.from().unwrap();
            if m.promotion().is_none() {
                let delta = pst(role, mover, to, endgame) - pst(role, mover, from, endgame);
                if delta < 0 {
                    bad += (-delta) as f32 / 100.0 * 1.5;
                }
            }
            if role == Role::King && !endgame && captured == 0 {
                bad += 1.5;
            }
            if role == Role::Queen && opening && captured == 0 {
                let home = match mover {
                    Color::White => Bitboard::from(Square::B1)
                        | Bitboard::from(Square::G1)
                        | Bitboard::from(Square::C1)
                        | Bitboard::from(Square::F1),
                    Color::Black => Bitboard::from(Square::B8)
                        | Bitboard::from(Square::G8)
                        | Bitboard::from(Square::C8)
                        | Bitboard::from(Square::F8),
                };
                let undeveloped = (home & board.by_color(mover) & (board.knights() | board.bishops())).count();
                if undeveloped >= 2 {
                    bad += 0.5;
                }
            }
            if role == Role::Rook && opening && captured == 0 && pos.castles().has_color(mover) {
                bad += 0.4;
            }
            let c = if mover == Color::White { 0 } else { 1 };
            if let Some((lf, lt)) = ctx.last[c] {
                if lt == from && lf == to && captured == 0 {
                    bad += 1.0;
                } else if opening && lt == from && captured == 0 && (board.attacks_to(from, !mover, board.occupied()).is_empty()) {
                    bad += 0.35;
                }
            }
            if opening && captured == 0 && matches!(role, Role::Knight | Role::Bishop) {
                let home = match (role, mover) {
                    (Role::Knight, Color::White) => from == Square::B1 || from == Square::G1,
                    (Role::Knight, Color::Black) => from == Square::B8 || from == Square::G8,
                    (Role::Bishop, Color::White) => from == Square::C1 || from == Square::F1,
                    (_, _) => from == Square::C8 || from == Square::F8,
                };
                let chased = (board.attacks_to(from, !mover, board.occupied())).any();
                if !home && !chased {
                    bad += 0.45;
                }
                if role == Role::Knight && matches!(to.file().char(), 'a' | 'h') {
                    bad += 0.4;
                }
            }
            if opening && role == Role::Pawn && captured == 0 {
                let (r_from, r_to) = (from.rank().to_u32(), to.rank().to_u32());
                let slow = match mover {
                    Color::White => r_from == 2 && r_to == 3,
                    Color::Black => r_from == 5 && r_to == 4,
                };
                if slow && matches!(from.file().char(), 'c' | 'd' | 'e' | 'f') {
                    bad += 0.5;
                }
            }
            if role == Role::Pawn && opening && captured == 0 {
                match from.file().char() {
                    'a' | 'h' => bad += 0.3,
                    'f' => bad += 0.3,
                    'b' | 'g' => bad += 0.15,
                    _ => {}
                }
            }
            if role == Role::Pawn && !endgame {
                if let Some(k) = board.king_of(mover) {
                    let kf = k.file().to_u32() as i32;
                    let pf = from.file().to_u32() as i32;
                    let castled = (kf >= 6 || kf <= 2) && (k.rank() == mover.backrank());
                    if castled && (kf - pf).abs() <= 1 && captured == 0 {
                        bad += 0.3;
                    }
                }
            }
        }
    }
    bad
}

pub fn score_from_badness(total: f32, plies: u32, base: u32) -> f32 {
    if plies == 0 {
        return 100.0;
    }
    let waste = plies.saturating_sub(base) as f32;
    let mean = (total + waste) / plies as f32;
    (100.0 * (-mean * 0.7).exp()).clamp(0.0, 100.0)
}

pub fn game_badness(start: &Chess, moves: &[Move], start_ply: u32) -> f32 {
    let mut pos = start.clone();
    let mut ctx = PlyCtx { ply: start_ply, ..Default::default() };
    let mut total = 0.0;
    for &m in moves {
        let mut child = pos.clone();
        child.play_unchecked(m);
        total += badness(&pos, m, &child, &ctx);
        ctx = ctx.after(&pos, m);
        pos = child;
    }
    total
}
