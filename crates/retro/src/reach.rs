//! Static reachability analysis: proves many targets impossible with readable reasons and
//! builds the permanent-obstacle map used by the search heuristic.

use shakmaty::{
    attacks, Bitboard, CastlingSide, Chess, Color, Piece, Position, PositionErrorKinds, Role, Square,
};

use crate::heur::{Col, Heur};
use crate::hungarian::{self, BIG};
use crate::spec::{castle_name, ci, color_name, king_home, role_name, rook_home, Slot, Target};
use crate::tables::{ridx, INF};
use crate::Reachability;

pub struct Analysis {
    pub reach: Reachability,
    pub heur: Option<Heur>,
}

fn sq_name(s: Square) -> String {
    s.to_string()
}

fn join_and(items: &[String]) -> String {
    match items.len() {
        0 => String::new(),
        1 => items[0].clone(),
        n => format!("{} and {}", items[..n - 1].join(", "), items[n - 1]),
    }
}

/// Heuristics built for earlier calls, keyed by their permanent-obstacle set.
pub(crate) type HeurCache = Vec<(Bitboard, Heur)>;

/// Pieces that provably never move between start and target.
fn compute_fixed(start: &Chess, tgt: &Target) -> (Bitboard, Vec<(Color, Role, Square)>, Vec<(Color, Role, Square)>) {
    let sb = start.board();
    let tb = &tgt.board;
    let mut fixed = Bitboard::EMPTY;
    for color in Color::ALL {
        let p = Piece { color, role: Role::Pawn };
        let mine = sb.by_piece(p);
        for sq in mine & tb.by_piece(p) & !tgt.wild {
            // Same pawn on the same square: it never moved, unless it was captured there and
            // another pawn of ours took its place. That needs another pawn behind it (same file or
            // within capturing reach), so only fix pawns no other pawn could ever replace.
            let replaceable = (mine & !Bitboard::from_square(sq)).into_iter().any(|o| {
                let dr = match color {
                    Color::White => sq.rank().to_u32() as i32 - o.rank().to_u32() as i32,
                    Color::Black => o.rank().to_u32() as i32 - sq.rank().to_u32() as i32,
                };
                dr > 0 && (sq.file().to_u32() as i32 - o.file().to_u32() as i32).abs() <= dr
            });
            if !replaceable {
                fixed.add(sq);
            }
        }
    }
    if let Some(tc) = tgt.castling {
        for color in Color::ALL {
            for side in [CastlingSide::KingSide, CastlingSide::QueenSide] {
                let rs = rook_home(color, side);
                if tc.contains(rs) && start.castles().has(color, side) {
                    fixed.add(rs);
                    fixed.add(king_home(color));
                }
            }
        }
    }
    // Pieces boxed in by permanent obstacles can't move either.
    let mut caged_kept = Vec::new();
    let mut caged_gone = Vec::new();
    loop {
        let mut changed = false;
        for sq in sb.occupied() & !fixed & !sb.pawns() {
            let piece = sb.piece_at(sq).unwrap();
            let moves = match piece.role {
                Role::Knight => attacks::knight_attacks(sq),
                Role::Bishop => attacks::bishop_attacks(sq, fixed),
                Role::Rook => attacks::rook_attacks(sq, fixed),
                Role::Queen => attacks::queen_attacks(sq, fixed),
                Role::King => attacks::king_attacks(sq),
                Role::Pawn => Bitboard::FULL,
            } & !fixed;
            if moves.is_empty() {
                let kept = !tgt.wild.contains(sq) && tgt.exact[ci(piece.color)].contains(&(piece.role, sq));
                if kept {
                    fixed.add(sq);
                    caged_kept.push((piece.color, piece.role, sq));
                    changed = true;
                } else if !caged_gone.iter().any(|&(_, _, s)| s == sq) {
                    caged_gone.push((piece.color, piece.role, sq));
                }
            }
        }
        if !changed {
            break;
        }
    }
    caged_gone.retain(|&(_, _, s)| !fixed.contains(s));
    (fixed, caged_kept, caged_gone)
}

fn counts(b: &shakmaty::Board, mask: Bitboard, color: Color) -> [u32; 7] {
    // pawn, knight, bishop(light), bishop(dark), rook, queen, king
    let c = b.by_color(color) & mask;
    [
        (c & b.pawns()).count() as u32,
        (c & b.knights()).count() as u32,
        (c & b.bishops() & Bitboard::LIGHT_SQUARES).count() as u32,
        (c & b.bishops() & Bitboard::DARK_SQUARES).count() as u32,
        (c & b.rooks()).count() as u32,
        (c & b.queens()).count() as u32,
        (c & b.kings()).count() as u32,
    ]
}

pub fn analyze(start: &Chess, tgt: &Target) -> Analysis {
    analyze_with(start, tgt, &mut Vec::new())
}

/// Like `analyze`, but reuses (and takes) a heuristic from `cache` when the obstacle set matches.
/// The returned heuristic is `Some` whenever the obstacle stage was reached (even if impossible),
/// so callers can put it back into the cache; check `reach.possible`.
pub(crate) fn analyze_with(start: &Chess, tgt: &Target, cache: &mut HeurCache) -> Analysis {
    let mut reasons: Vec<String> = Vec::new();
    let mut notes: Vec<String> = tgt.parse_notes.clone();
    let sb = start.board();
    let tb = &tgt.board;
    let keep = !tgt.wild;

    // --- Kings and pawns on the target board.
    for color in Color::ALL {
        let k = (tb.by_color(color) & tb.kings()).count();
        if k > 1 {
            reasons.push(format!("{} has {} kings.", color_name(color), k));
        }
        if k == 0 && tgt.wild.is_empty() {
            reasons.push(format!("{} has no king.", color_name(color)));
        }
    }
    let back = tb.pawns() & Bitboard::BACKRANKS;
    if back.any() {
        let names: Vec<String> = back.into_iter().map(sq_name).collect();
        reasons.push(format!(
            "There's a pawn on {} — pawns can never stand on the first or last rank (they promote).",
            names.join(", ")
        ));
    }

    // --- Material can only decrease (promotions only turn pawns into pieces).
    let from_initial = *start == Chess::default();
    let start_label = if from_initial { "the starting position" } else { "the start position" };
    let sc_all = [counts(sb, Bitboard::FULL, Color::White), counts(sb, Bitboard::FULL, Color::Black)];
    let tc_all = [counts(tb, keep, Color::White), counts(tb, keep, Color::Black)];
    let mut missing = [0i32; 2];
    for color in Color::ALL {
        let c = ci(color);
        let (s, t) = (&sc_all[c], &tc_all[c]);
        let s_total: u32 = s.iter().sum();
        let t_total: u32 = t.iter().sum();
        missing[c] = s_total as i32 - t_total as i32;
        if t[0] > s[0] {
            reasons.push(format!(
                "{} has {} pawns, but had only {} in {} (pawns can't be added).",
                color_name(color),
                t[0],
                s[0],
                start_label
            ));
        }
        if t_total > s_total {
            reasons.push(format!(
                "{} has {} pieces (pawns included), but had only {} in {}; captured pieces never come back.",
                color_name(color),
                t_total,
                s_total,
                start_label
            ));
        }
        // Promotions needed.
        let bishops_by_colour = !tgt.pieces_anywhere || tgt.bishop_colors;
        let mut extra = 0u32;
        let mut what = Vec::new();
        let add = |n: u32, s: u32, label: &str, what: &mut Vec<String>| {
            if n > s {
                what.push(format!("{} extra {}", n - s, label));
                n - s
            } else {
                0
            }
        };
        extra += add(t[1], s[1], "knight(s)", &mut what);
        if bishops_by_colour {
            extra += add(t[2], s[2], "light-squared bishop(s)", &mut what);
            extra += add(t[3], s[3], "dark-squared bishop(s)", &mut what);
        } else {
            extra += add(t[2] + t[3], s[2] + s[3], "bishop(s)", &mut what);
        }
        extra += add(t[4], s[4], "rook(s)", &mut what);
        extra += add(t[5], s[5], "queen(s)", &mut what);
        let spare = s[0].saturating_sub(t[0]);
        if extra > 0 {
            if extra > spare {
                reasons.push(format!(
                    "{} has {} compared with {}, which needs {} promotion(s), but only {} {} pawn(s) are gone.",
                    color_name(color),
                    what.join(", "),
                    start_label,
                    extra,
                    spare,
                    color_name(color).to_lowercase()
                ));
            } else {
                notes.push(format!(
                    "{} must have promoted at least {} pawn(s) ({}).",
                    color_name(color),
                    extra,
                    what.join(", ")
                ));
            }
        }
    }

    // --- Castling rights can't be regained.
    if let Some(tcastle) = tgt.castling {
        let mut regained: Vec<String> = Vec::new();
        let mut lost_in_place: Vec<String> = Vec::new();
        for color in Color::ALL {
            for side in [CastlingSide::KingSide, CastlingSide::QueenSide] {
                let rs = rook_home(color, side);
                let want = tcastle.contains(rs);
                let has = start.castles().has(color, side);
                if want && !has {
                    regained.push(castle_name(color, side));
                } else if has && !want && tb.piece_at(king_home(color)) == Some(Piece { color, role: Role::King })
                    && tb.piece_at(rs) == Some(Piece { color, role: Role::Rook })
                {
                    lost_in_place.push(castle_name(color, side));
                }
            }
        }
        match regained.len() {
            0 => {}
            1 => reasons.push(format!(
                "The target still allows {} castling, but that right is already gone in {} — castling rights never come back.",
                regained[0], start_label
            )),
            _ => reasons.push(format!(
                "The target still allows castling ({}), but those rights are already gone in {} — castling rights never come back.",
                regained.join(", "), start_label
            )),
        }
        match lost_in_place.len() {
            0 => {}
            1 => notes.push(format!(
                "The {} castling right was lost even though king and rook are on their home squares, so one of them moved and came back.",
                lost_in_place[0]
            )),
            4 => notes.push(
                "All four castling rights were lost even though kings and rooks stand on their home squares, so each king or rook moved and came back."
                    .to_string(),
            ),
            _ => notes.push(format!(
                "The {} castling rights were lost even though the kings and rooks stand on their home squares, so in each case the king or rook moved and came back.",
                join_and(&lost_in_place)
            )),
        }
        for color in Color::ALL {
            let kept: Vec<String> = [CastlingSide::KingSide, CastlingSide::QueenSide]
                .into_iter()
                .filter(|&s| tcastle.contains(rook_home(color, s)) && start.castles().has(color, s))
                .map(|s| castle_name(color, s))
                .collect();
            if !kept.is_empty() && !from_initial {
                // nothing extra to say for A->B
            } else if !kept.is_empty() {
                notes.push(format!(
                    "{} can still castle ({}), so its king{} never moved.",
                    color_name(color),
                    kept.join(", ").replace(&format!("{} ", color_name(color)), ""),
                    if kept.len() == 2 { " and both rooks" } else { " and that rook" }
                ));
            }
        }
    }

    // --- Checks (only meaningful for a concrete target).
    if tgt.concrete {
        let pe = tgt.position_errors;
        if pe.contains(PositionErrorKinds::OPPOSITE_CHECK) {
            reasons.push(format!(
                "{} is in check but it's {}'s turn — the side that just moved can't leave its own king in check.",
                color_name(!tgt.fen_turn),
                color_name(tgt.fen_turn)
            ));
        }
        if pe.contains(PositionErrorKinds::IMPOSSIBLE_CHECK) {
            reasons.push(
                "The king to move is in a check that no single legal move could have given (e.g. a triple check, or two pieces checking along lines no move could open)."
                    .to_string(),
            );
        }
        if let Some(p) = &tgt.position {
            if let Some(ep) = p.legal_ep_square() {
                let mover = !p.turn();
                let file = ep.file().char();
                let (r1, r2) = if mover == Color::White { (2, 4) } else { (7, 5) };
                notes.push(format!(
                    "{}'s last move must have been the pawn double step {}{}–{}{} (en passant is possible).",
                    color_name(mover),
                    file,
                    r1,
                    file,
                    r2
                ));
            }
        }
    }

    // --- Permanent obstacles.
    let (fixed, caged_kept, caged_gone) = compute_fixed(start, tgt);
    for &(color, role, sq) in &caged_kept {
        notes.push(format!(
            "{}'s {} on {} never moved — it's boxed in by pieces that never move.",
            color_name(color),
            role_name(role),
            sq
        ));
    }
    let mut heur = match cache.iter().position(|(f, _)| *f == fixed) {
        Some(i) => cache.swap_remove(i).1,
        None => Heur::new(tgt, fixed),
    };
    let tables_probe = &heur.tables;
    for &(color, role, sq) in &caged_gone {
        // It must have been captured where it stood.
        let mut reachable = false;
        for s in sb.by_color(!color) {
            let r = sb.role_at(s).unwrap();
            let ok = match r {
                Role::Pawn => {
                    tables_probe.pdist(ci(!color), s, sq) < INF
                        || (0..4).any(|ri| tables_probe.promo(ci(!color), ri, s, sq) < INF)
                }
                _ => tables_probe.dist(ridx(r), s, sq) < INF,
            };
            if ok {
                reachable = true;
                break;
            }
        }
        if reachable {
            notes.push(format!(
                "{}'s {} on {} is gone but could never move (boxed in), so it was captured on {}.",
                color_name(color),
                role_name(role),
                sq,
                sq
            ));
        } else {
            reasons.push(format!(
                "{}'s {} on {} is missing, but it was boxed in and no {} piece could ever reach {} to capture it.",
                color_name(color),
                role_name(role),
                sq,
                color_name(!color).to_lowercase(),
                sq
            ));
        }
    }

    // --- Pawn structure: minimum captures needed to change files.
    for color in Color::ALL {
        let c = ci(color);
        let p = Piece { color, role: Role::Pawn };
        let rows: Vec<Square> = sb.by_piece(p).into_iter().collect();
        let cols: Vec<Square> = (tb.by_piece(p) & keep).into_iter().collect();
        if cols.len() > rows.len() || rows.is_empty() && cols.is_empty() {
            continue;
        }
        let n = rows.len();
        let mut a = vec![0i32; n * n];
        for (i, &f) in rows.iter().enumerate() {
            for j in 0..n {
                a[i * n + j] = if j < cols.len() {
                    let t = cols[j];
                    if tables_probe.pdist(c, f, t) < INF {
                        f.file().distance(t.file()) as i32
                    } else {
                        BIG
                    }
                } else {
                    0
                };
            }
        }
        let (caps, _) = hungarian::solve(n, &a);
        if caps >= BIG {
            reasons.push(format!(
                "{}'s pawns can't be matched up with the pawns in {}: pawns only move forward, and change files only by capturing.",
                color_name(color),
                start_label
            ));
        } else if caps > 0 {
            let victims = missing[ci(!color)];
            if caps > victims {
                reasons.push(format!(
                    "{}'s pawns must have captured at least {} time(s) to change files, but {} is only missing {} piece(s).",
                    color_name(color),
                    caps,
                    color_name(!color),
                    victims.max(0)
                ));
            } else {
                notes.push(format!(
                    "{}'s pawn structure needs at least {} pawn capture(s).",
                    color_name(color),
                    caps
                ));
            }
        }
    }
    for color in Color::ALL {
        let m = missing[ci(color)];
        if m > 0 && tgt.wild.is_empty() {
            notes.push(format!(
                "{} must have captured {} {} piece(s).",
                color_name(!color),
                m,
                color_name(color).to_lowercase()
            ));
        }
    }

    if !reasons.is_empty() {
        return Analysis {
            reach: Reachability { possible: false, reasons, notes, lower_bound_plies: 0 },
            heur: Some(heur),
        };
    }

    // --- Heuristic lower bound; also catches pieces that can't reach their squares.
    for color in Color::ALL {
        let a = heur.compute_assign(sb, start.castles(), color);
        if a >= INF {
            reasons.push(explain_unreachable(&heur, start, color));
        }
    }
    let lb = heur.lb(start);
    if reasons.is_empty() && lb >= crate::heur::PINF {
        reasons.push("The pieces can't be brought to their target squares.".to_string());
    }
    if !reasons.is_empty() {
        return Analysis {
            reach: Reachability { possible: false, reasons, notes, lower_bound_plies: 0 },
            heur: Some(heur),
        };
    }
    notes.dedup();
    Analysis {
        reach: Reachability { possible: true, reasons, notes, lower_bound_plies: lb },
        heur: Some(heur),
    }
}

fn explain_unreachable(heur: &Heur, start: &Chess, color: Color) -> String {
    let b = start.board();
    let ct = (
        start.castles().has(color, CastlingSide::KingSide),
        start.castles().has(color, CastlingSide::QueenSide),
    );
    let rows: Vec<(Role, Square)> = Role::ALL
        .into_iter()
        .flat_map(|r| b.by_piece(Piece { color, role: r }).into_iter().map(move |s| (r, s)))
        .collect();
    for &col in heur.cols(color) {
        let any = rows.iter().any(|&(r, s)| heur.piece_cost(color, r, s, col, ct) < INF);
        if !any {
            return match col {
                Col::Exact(Role::Bishop, sq) => format!(
                    "No {} piece can end up as the bishop on {}: bishops never change square colour, and no pawn could promote there.",
                    color_name(color).to_lowercase(),
                    sq
                ),
                Col::Exact(r, sq) => format!(
                    "No {} piece can reach {} to be the {} there.",
                    color_name(color).to_lowercase(),
                    sq,
                    role_name(r)
                ),
                Col::Slot(sl) => format!(
                    "{} can't end up with that many {}s (it would need a promotion that can't happen).",
                    color_name(color),
                    match sl {
                        Slot::BishopLight => "light-squared bishop",
                        Slot::BishopDark => "dark-squared bishop",
                        other => role_name(other.role()),
                    }
                ),
            };
        }
    }
    format!(
        "{}'s pieces can't all reach their target squares at the same time (some square can only be reached by a piece that's needed elsewhere, or by a pawn that can't get there).",
        color_name(color)
    )
}
