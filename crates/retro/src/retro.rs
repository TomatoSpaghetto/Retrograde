use std::num::NonZeroU32;

use shakmaty::{
    attacks, zobrist::Zobrist64, Bitboard, CastlingMode, Chess, Color, EnPassantMode, File, Move, Piece,
    Position, Rank, Role, Square,
};

pub struct Unmove {
    pub pred: Chess,
    pub mv: Move,
    pub uncaptured: Option<Role>,
}

const RESTORE: [Role; 5] = [Role::Queen, Role::Rook, Role::Bishop, Role::Knight, Role::Pawn];

fn hash(pos: &Chess) -> u64 {
    pos.zobrist_hash::<Zobrist64>(EnPassantMode::Legal).0
}

pub fn unmoves(pos: &Chess) -> Vec<Unmove> {
    let setup = pos.to_setup(EnPassantMode::Legal);
    let board = &setup.board;
    let x = setup.turn;
    let y = !x;
    let occ = board.occupied();
    let empty = !occ;
    let want = hash(pos);
    let rights = setup.castling_rights;
    let y_king_fixed = (rights & board.by_color(y) & Bitboard::from_rank(y.backrank())).any();
    let fullmoves = if y == Color::Black { setup.fullmoves.get().saturating_sub(1).max(1) } else { setup.fullmoves.get() };
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let corners = |c: Color| Bitboard::from_square(Square::from_coords(File::A, c.backrank())) | Bitboard::from_square(Square::from_coords(File::H, c.backrank()));
    let home = |c: Color| Square::from_coords(File::E, c.backrank());
    let lost = |from: Square, to: Square, piece: Piece, uncaptured: Option<Role>| -> Bitboard {
        let mut b = Bitboard::EMPTY;
        if piece.role == Role::King && from == home(y) {
            b |= corners(y) & board.rooks() & board.by_color(y);
        }
        if piece.role == Role::Rook && corners(y).contains(from) {
            b |= Bitboard::from_square(from);
        }
        if uncaptured == Some(Role::Rook) && corners(x).contains(to) && board.king_of(x) == Some(home(x)) {
            b |= Bitboard::from_square(to);
        }
        b
    };
    let mut attempt_once = |put: &[(Square, Piece)], clear: &[Square], extra_rights: Bitboard, ep: Option<Square>,
                            from: Square, to: Square, promo: Option<Role>, castle: bool, uncaptured: Option<Role>| -> bool {
        let mut s = setup.clone();
        for &sq in clear {
            s.board.discard_piece_at(sq);
        }
        for &(sq, pc) in put {
            s.board.set_piece_at(sq, pc);
        }
        s.turn = y;
        s.castling_rights = rights | extra_rights;
        s.ep_square = ep;
        s.halfmoves = if uncaptured.is_some() || promo.is_some() || put.iter().any(|(_, p)| p.role == Role::Pawn && p.color == y) {
            0
        } else {
            setup.halfmoves.saturating_sub(1)
        };
        s.fullmoves = NonZeroU32::new(fullmoves).unwrap();
        let Ok(pred) = s.position::<Chess>(CastlingMode::Standard) else { return false };
        let mut mv = None;
        for m in pred.legal_moves() {
            let fits = match m {
                Move::Castle { king, .. } => castle && king == from,
                _ => !castle && m.from() == Some(from) && m.to() == to && m.promotion() == promo,
            };
            if fits {
                mv = Some(m);
                break;
            }
        }
        let Some(mv) = mv else { return false };
        let mut after = pred.clone();
        after.play_unchecked(mv);
        if hash(&after) != want {
            return false;
        }
        if seen.insert((hash(&pred), from, to, promo)) {
            out.push(Unmove { pred, mv, uncaptured });
        }
        true
    };
    let mut attempt = |put: &[(Square, Piece)], clear: &[Square], need: Bitboard, ep: Option<Square>,
                       from: Square, to: Square, promo: Option<Role>, castle: bool, uncaptured: Option<Role>| {
        let piece = put.first().map(|p| p.1).unwrap_or(Piece { color: y, role: Role::Pawn });
        let extra = lost(from, to, piece, uncaptured) | need;
        if extra != need && attempt_once(put, clear, extra, ep, from, to, promo, castle, uncaptured) {
            return;
        }
        attempt_once(put, clear, need, ep, from, to, promo, castle, uncaptured);
    };

    let fwd: i32 = if y == Color::White { 8 } else { -8 };
    let sq_off = |sq: Square, d: i32| -> Option<Square> {
        let i = sq as i32 + d;
        (0..64).contains(&i).then(|| Square::new(i as u32))
    };

    for to in board.by_color(y) {
        let Some(piece) = board.piece_at(to) else { continue };
        let role = piece.role;
        if role == Role::King && y_king_fixed {
            continue;
        }
        if role == Role::Rook && rights.contains(to) {
            continue;
        }
        let restores: Vec<Option<Role>> = std::iter::once(None)
            .chain(RESTORE.iter().copied().filter(|&r| r != Role::Pawn || !(to.rank() == Rank::First || to.rank() == Rank::Eighth)).map(Some))
            .collect();
        match role {
            Role::Pawn => {
                if let Some(from) = sq_off(to, -fwd) {
                    if empty.contains(from) && from.rank() != y.backrank() {
                        attempt(&[(from, piece)], &[to], Bitboard::EMPTY, None, from, to, None, false, None);
                        if let Some(from2) = sq_off(to, -2 * fwd) {
                            if to.rank() == y.relative_rank(Rank::Fourth) && empty.contains(from2) {
                                attempt(&[(from2, piece)], &[to], Bitboard::EMPTY, None, from2, to, None, false, None);
                            }
                        }
                    }
                }
                for from in attacks::pawn_attacks(x, to) & empty {
                    if from.rank() == y.backrank() {
                        continue;
                    }
                    for r in restores.iter().flatten() {
                        attempt(&[(from, piece), (to, Piece { color: x, role: *r })], &[], Bitboard::EMPTY, None, from, to, None, false, Some(*r));
                    }
                    if to.rank() == y.relative_rank(Rank::Sixth) {
                        if let (Some(cap), Some(start)) = (sq_off(to, -fwd), sq_off(to, fwd)) {
                            if empty.contains(cap) && empty.contains(start) {
                                attempt(&[(from, piece), (cap, Piece { color: x, role: Role::Pawn })], &[to], Bitboard::EMPTY, Some(to), from, to, None, false, Some(Role::Pawn));
                            }
                        }
                    }
                }
            }
            _ => {
                if role != Role::King && to.rank() == y.relative_rank(Rank::Eighth) {
                    let pawn = Piece { color: y, role: Role::Pawn };
                    if let Some(from) = sq_off(to, -fwd) {
                        if empty.contains(from) {
                            attempt(&[(from, pawn)], &[to], Bitboard::EMPTY, None, from, to, Some(role), false, None);
                        }
                    }
                    for from in attacks::pawn_attacks(x, to) & empty {
                        for r in restores.iter().flatten() {
                            attempt(&[(from, pawn), (to, Piece { color: x, role: *r })], &[], Bitboard::EMPTY, None, from, to, Some(role), false, Some(*r));
                        }
                    }
                }
                for from in attacks::attacks(to, piece, occ) & empty {
                    for &r in &restores {
                        match r {
                            None => attempt(&[(from, piece)], &[to], Bitboard::EMPTY, None, from, to, None, false, None),
                            Some(r) => attempt(&[(from, piece), (to, Piece { color: x, role: r })], &[], Bitboard::EMPTY, None, from, to, None, false, Some(r)),
                        }
                    }
                }
                if role == Role::King && to.rank() == y.backrank() && (to.file() == File::G || to.file() == File::C) {
                    let back = y.backrank();
                    let king_from = Square::from_coords(File::E, back);
                    let (rook_from, rook_to) = if to.file() == File::G {
                        (Square::from_coords(File::H, back), Square::from_coords(File::F, back))
                    } else {
                        (Square::from_coords(File::A, back), Square::from_coords(File::D, back))
                    };
                    let rook = Piece { color: y, role: Role::Rook };
                    if board.piece_at(rook_to) == Some(rook) && empty.contains(king_from) && empty.contains(rook_from) {
                        attempt(
                            &[(king_from, piece), (rook_from, rook)],
                            &[to, rook_to],
                            Bitboard::from_square(rook_from),
                            None,
                            king_from,
                            to,
                            None,
                            true,
                            None,
                        );
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use shakmaty::fen::Fen;

    fn pos(fen: &str) -> Chess {
        fen.parse::<Fen>().unwrap().into_position(CastlingMode::Standard).unwrap()
    }

    #[test]
    fn real_predecessors_are_found() {
        let games = [
            "e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6 c1e3 e7e5 d4b3 c8e6 f2f3 f8e7 d1d2 e8g8 e1c1 b8d7 g2g4 b7b5 g4g5 b5b4 c3e2 f6e8 f3f4 a6a5 f4f5 a5a4 b3d4 e5d4 e2d4 b4b3 c2b3 a4b3 a2b3",
            "d2d4 g8f6 c2c4 e7e6 b1c3 f8b4 e2e3 e8g8 f1d3 d7d5 g1f3 c7c5 e1g1 d5c4 d3c4 b8c6 a2a3 b4c3 b2c3 d8c7",
            "e2e4 d7d5 e4d5 d8d5 b1c3 d5a5 d2d4 g8f6 g1f3 c8f5 f3e5 c7c6 g2g4 f5e6 f1g2 b8d7 e5d7 f6d7",
            "e2e4 e7e5 f2f4 e5f4 g1f3 g7g5 h2h4 g5g4 f3e5 g8f6 d2d4 d7d6 e5d3 f6e4 c1f4 d8e7",
            "a2a4 b7b5 a4b5 a7a6 b5a6 c8b7 a6b7 b8c6 b7a8q h7h5 a8a7 h5h4 g2g4 h4g3",
        ];
        for g in games {
            let mut p = Chess::default();
            for u in g.split(' ') {
                let m = u.parse::<shakmaty::uci::UciMove>().unwrap().to_move(&p).unwrap();
                let mut next = p.clone();
                next.play_unchecked(m);
                let back = unmoves(&next);
                let h = hash(&p);
                assert!(back.iter().any(|b| hash(&b.pred) == h && b.mv == m), "missing predecessor for {u} in {g}");
                for b in &back {
                    let mut c = b.pred.clone();
                    c.play_unchecked(b.mv);
                    assert_eq!(hash(&c), hash(&next));
                }
                p = next;
            }
        }
    }

    #[test]
    fn castling_and_en_passant() {
        let p = pos("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPPBPPP/RNBQ1RK1 b kq - 3 3");
        assert!(unmoves(&p).iter().any(|u| matches!(u.mv, Move::Castle { .. })));
        let p = pos("rnbqkbnr/ppp2ppp/3P4/4p3/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3");
        assert!(unmoves(&p).iter().any(|u| matches!(u.mv, Move::EnPassant { .. })));
    }
}
