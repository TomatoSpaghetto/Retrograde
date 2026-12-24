//! Small helpers: UCI/SAN conversion, replay and verification.

use shakmaty::{
    fen::Fen, san::SanPlus, uci::UciMove, CastlingMode, CastlingSide, Chess, Color, EnPassantMode,
    Move, Position, Role,
};

use crate::heur::splitmix;
use crate::spec::Target;

pub fn uci(m: Move) -> String {
    m.to_uci(CastlingMode::Standard).to_string()
}

pub fn fen(pos: &Chess) -> String {
    Fen::from_position(pos, EnPassantMode::Legal).to_string()
}

/// Replays UCI moves from `start`; errors on the first illegal move.
pub fn replay(start: &Chess, ucis: &[String]) -> Result<Chess, String> {
    let mut pos = start.clone();
    for (i, u) in ucis.iter().enumerate() {
        let um = UciMove::from_ascii(u.as_bytes()).map_err(|_| format!("bad UCI move '{u}'"))?;
        let m = um
            .to_move(&pos)
            .map_err(|_| format!("move {} ({u}) is illegal", i + 1))?;
        pos.play_unchecked(m);
    }
    Ok(pos)
}

/// SAN (with check/mate suffixes) for a move sequence.
pub fn san_line(start: &Chess, moves: &[Move]) -> Vec<String> {
    let mut pos = start.clone();
    moves
        .iter()
        .map(|&m| SanPlus::from_move_and_play_unchecked(&mut pos, m).to_string())
        .collect()
}

/// Order-independent identity of a move inside a plan.
#[inline]
pub fn move_key(color: Color, m: Move) -> u64 {
    let (role, from, to) = match m {
        Move::Castle { king, rook } => {
            let side = if rook.file() > king.file() { CastlingSide::KingSide } else { CastlingSide::QueenSide };
            (Role::King, king, side.king_to(color))
        }
        _ => (m.role(), m.from().unwrap_or(m.to()), m.to()),
    };
    let promo = m.promotion().map(|r| r as u64).unwrap_or(0);
    splitmix(
        (color as u64) << 40
            | (role as u64) << 32
            | (from as u64) << 16
            | (to as u64) << 8
            | promo,
    )
}

/// Plan identity of a whole game: commutative sum of move keys.
pub fn plan_key(start: &Chess, moves: &[Move]) -> u64 {
    let mut turn = start.turn();
    let mut k = 0u64;
    for &m in moves {
        k = k.wrapping_add(move_key(turn, m));
        turn = !turn;
    }
    k
}

/// Replays `moves` (round-tripping through UCI text) and checks the target is matched.
pub fn verify(start: &Chess, moves: &[Move], tgt: &Target) -> Option<Chess> {
    let ucis: Vec<String> = moves.iter().map(|&m| uci(m)).collect();
    let end = replay(start, &ucis).ok()?;
    if tgt.matches(&end) {
        Some(end)
    } else {
        None
    }
}

/// Ply number of a position in its game (from the FEN move counters).
pub fn game_ply(pos: &Chess) -> u32 {
    (pos.fullmoves().get() - 1) * 2 + if pos.turn() == Color::Black { 1 } else { 0 }
}
