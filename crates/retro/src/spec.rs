//! Target specification: what counts as "reaching" the target (exact or with wildcards).

use shakmaty::{
    fen::Fen, Bitboard, Board, CastlingMode, CastlingSide, Chess, Color, Piece, Position,
    PositionErrorKinds, Role, Setup, Square,
};

use crate::MatchOptions;

/// A target piece that may stand anywhere (pieces_anywhere mode).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    Knight,
    Bishop,
    BishopLight,
    BishopDark,
    Rook,
    Queen,
}

impl Slot {
    pub fn accepts(self, role: Role, sq: Square) -> bool {
        match self {
            Slot::Knight => role == Role::Knight,
            Slot::Bishop => role == Role::Bishop,
            Slot::BishopLight => role == Role::Bishop && sq.is_light(),
            Slot::BishopDark => role == Role::Bishop && sq.is_dark(),
            Slot::Rook => role == Role::Rook,
            Slot::Queen => role == Role::Queen,
        }
    }
    pub fn role(self) -> Role {
        match self {
            Slot::Knight => Role::Knight,
            Slot::Bishop | Slot::BishopLight | Slot::BishopDark => Role::Bishop,
            Slot::Rook => Role::Rook,
            Slot::Queen => Role::Queen,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Target {
    /// Target board as written in the FEN.
    pub raw_board: Board,
    /// Target board with wildcard squares cleared.
    pub board: Board,
    pub wild: Bitboard,
    pub pieces_anywhere: bool,
    pub bishop_colors: bool,
    /// Required side to move (None = ignored).
    pub turn: Option<Color>,
    /// Side to move written in the FEN (for display / analysis).
    pub fen_turn: Color,
    /// Required castling rights as rook squares (None = ignored).
    pub castling: Option<Bitboard>,
    /// Required legal en passant square (None = ignored).
    pub ep: Option<Option<Square>>,
    /// Pieces that must stand on exact squares, per colour.
    pub exact: [Vec<(Role, Square)>; 2],
    /// Pieces that may stand anywhere (pieces_anywhere), per colour.
    pub slots: [Vec<Slot>; 2],
    /// A lenient position built from the target, when possible (for check analysis).
    pub position: Option<Chess>,
    /// shakmaty's complaints about the target as a concrete position.
    pub position_errors: PositionErrorKinds,
    /// Notes produced while parsing (e.g. ignored castling rights).
    pub parse_notes: Vec<String>,
    /// True when the target is a single concrete position (no wildcards).
    pub concrete: bool,
}

pub fn ci(c: Color) -> usize {
    match c {
        Color::White => 0,
        Color::Black => 1,
    }
}

pub fn parse_start(start_fen: Option<&str>) -> Result<Chess, String> {
    match start_fen.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(Chess::default()),
        Some(f) => {
            let fen = Fen::from_ascii(f.as_bytes())
                .map_err(|e| format!("Couldn't read the start position FEN: {e}"))?;
            let setup = fen.into_setup();
            match setup.position::<Chess>(CastlingMode::Standard) {
                Ok(p) => Ok(p),
                Err(e) => {
                    let kinds = e.kinds();
                    // Tolerate stale castling / en passant fields, nothing else.
                    let lenient = e
                        .ignore_invalid_castling_rights()
                        .or_else(|e| e.ignore_invalid_ep_square());
                    match lenient {
                        Ok(p) if !kinds.intersects(
                            PositionErrorKinds::all()
                                - PositionErrorKinds::INVALID_CASTLING_RIGHTS
                                - PositionErrorKinds::INVALID_EP_SQUARE,
                        ) =>
                        {
                            Ok(p)
                        }
                        _ => Err(format!(
                            "The start position isn't a legal position: {}",
                            describe_errors(kinds).join("; ")
                        )),
                    }
                }
            }
        }
    }
}

pub fn describe_errors(kinds: PositionErrorKinds) -> Vec<String> {
    let mut v = Vec::new();
    if kinds.contains(PositionErrorKinds::EMPTY_BOARD) {
        v.push("the board is empty".to_string());
    }
    if kinds.contains(PositionErrorKinds::MISSING_KING) {
        v.push("a king is missing (each side needs exactly one)".to_string());
    }
    if kinds.contains(PositionErrorKinds::TOO_MANY_KINGS) {
        v.push("a side has more than one king".to_string());
    }
    if kinds.contains(PositionErrorKinds::PAWNS_ON_BACKRANK) {
        v.push("there is a pawn on the first or last rank".to_string());
    }
    if kinds.contains(PositionErrorKinds::INVALID_CASTLING_RIGHTS) {
        v.push("castling rights don't match the king and rook placement".to_string());
    }
    if kinds.contains(PositionErrorKinds::INVALID_EP_SQUARE) {
        v.push("the en passant square doesn't fit the position".to_string());
    }
    if kinds.contains(PositionErrorKinds::OPPOSITE_CHECK) {
        v.push("the side that just moved is in check".to_string());
    }
    if kinds.contains(PositionErrorKinds::IMPOSSIBLE_CHECK) {
        v.push("the king is in a check that no legal last move could have given".to_string());
    }
    if kinds.contains(PositionErrorKinds::TOO_MUCH_MATERIAL) {
        v.push("a side has too many pieces".to_string());
    }
    v
}

pub fn parse_square(s: &str) -> Result<Square, String> {
    Square::from_ascii(s.trim().as_bytes()).map_err(|_| format!("'{s}' isn't a square name"))
}

impl Target {
    pub fn parse(target_fen: &str, opts: &MatchOptions) -> Result<Target, String> {
        let fen = Fen::from_ascii(target_fen.trim().as_bytes())
            .map_err(|e| format!("Couldn't read the target FEN: {e}"))?;
        let setup: Setup = fen.into_setup();
        let mut wild = Bitboard::EMPTY;
        for s in &opts.any_squares {
            wild.add(parse_square(s)?);
        }
        let raw_board = setup.board.clone();
        let mut board = raw_board.clone();
        for sq in wild {
            board.discard_piece_at(sq);
        }
        let concrete = wild.is_empty() && !opts.pieces_anywhere;
        let mut parse_notes = Vec::new();

        // Castling rights: keep only rights whose king and rook are on their home squares.
        let mut castle_bb = Bitboard::EMPTY;
        for color in Color::ALL {
            for side in [CastlingSide::KingSide, CastlingSide::QueenSide] {
                let rook_sq = rook_home(color, side);
                if setup.castling_rights.contains(rook_sq) {
                    let king_ok = raw_board.piece_at(king_home(color))
                        == Some(Piece { color, role: Role::King });
                    let rook_ok =
                        raw_board.piece_at(rook_sq) == Some(Piece { color, role: Role::Rook });
                    if king_ok && rook_ok {
                        castle_bb.add(rook_sq);
                    } else {
                        parse_notes.push(format!(
                            "Ignored the {} castling right in the target FEN: the king or rook isn't on its home square.",
                            castle_name(color, side)
                        ));
                    }
                }
            }
        }

        // Lenient concrete position (needs both kings).
        let mut lenient_setup = setup.clone();
        lenient_setup.castling_rights = castle_bb;
        let (position, position_errors) = match lenient_setup.position::<Chess>(CastlingMode::Standard)
        {
            Ok(p) => (Some(p), PositionErrorKinds::empty()),
            Err(e) => {
                let kinds = e.kinds();
                let p = e
                    .ignore_invalid_ep_square()
                    .or_else(|e| e.ignore_impossible_check())
                    .or_else(|e| e.ignore_too_much_material())
                    .or_else(|e| e.ignore_invalid_castling_rights())
                    .ok();
                (p, kinds)
            }
        };
        if position_errors.contains(PositionErrorKinds::INVALID_EP_SQUARE) && !opts.ignore_en_passant
        {
            parse_notes.push(
                "Ignored the en passant square in the target FEN: no pawn could have just made that double step."
                    .to_string(),
            );
        }

        let ep = if opts.ignore_en_passant || !concrete {
            None
        } else {
            Some(position.as_ref().and_then(|p| p.legal_ep_square()))
        };

        let mut exact: [Vec<(Role, Square)>; 2] = [Vec::new(), Vec::new()];
        let mut slots: [Vec<Slot>; 2] = [Vec::new(), Vec::new()];
        for sq in board.occupied() {
            let piece = board.piece_at(sq).unwrap();
            let c = ci(piece.color);
            let anywhere = opts.pieces_anywhere && !matches!(piece.role, Role::King | Role::Pawn);
            if anywhere {
                let slot = match piece.role {
                    Role::Knight => Slot::Knight,
                    Role::Bishop if opts.bishop_square_colors => {
                        if sq.is_light() {
                            Slot::BishopLight
                        } else {
                            Slot::BishopDark
                        }
                    }
                    Role::Bishop => Slot::Bishop,
                    Role::Rook => Slot::Rook,
                    _ => Slot::Queen,
                };
                slots[c].push(slot);
            } else {
                exact[c].push((piece.role, sq));
            }
        }

        Ok(Target {
            raw_board,
            board,
            wild,
            pieces_anywhere: opts.pieces_anywhere,
            bishop_colors: opts.bishop_square_colors,
            turn: if opts.ignore_side_to_move { None } else { Some(setup.turn) },
            fen_turn: setup.turn,
            castling: if opts.ignore_castling { None } else { Some(castle_bb) },
            ep,
            exact,
            slots,
            position,
            position_errors,
            parse_notes,
            concrete,
        })
    }

    /// Number of target pieces (exact + slots) of a colour.
    pub fn count(&self, c: Color) -> u32 {
        (self.exact[ci(c)].len() + self.slots[ci(c)].len()) as u32
    }

    #[inline]
    pub fn matches_board(&self, b: &Board) -> bool {
        if self.concrete {
            return *b == self.board;
        }
        let keep = !self.wild;
        for color in Color::ALL {
            for role in Role::ALL {
                let p = Piece { color, role };
                let cur = b.by_piece(p) & keep;
                let tgt = self.board.by_piece(p);
                if !self.pieces_anywhere || matches!(role, Role::King | Role::Pawn) {
                    if cur != tgt {
                        return false;
                    }
                } else if role == Role::Bishop && self.bishop_colors {
                    if (cur & Bitboard::LIGHT_SQUARES).count() != (tgt & Bitboard::LIGHT_SQUARES).count()
                        || (cur & Bitboard::DARK_SQUARES).count()
                            != (tgt & Bitboard::DARK_SQUARES).count()
                    {
                        return false;
                    }
                } else if cur.count() != tgt.count() {
                    return false;
                }
            }
        }
        true
    }

    #[inline]
    pub fn matches(&self, pos: &Chess) -> bool {
        if let Some(t) = self.turn {
            if pos.turn() != t {
                return false;
            }
        }
        if !self.matches_board(pos.board()) {
            return false;
        }
        if let Some(cr) = self.castling {
            if pos.castles().castling_rights() != cr {
                return false;
            }
        }
        if let Some(ep) = self.ep {
            if pos.legal_ep_square() != ep {
                return false;
            }
        }
        true
    }
}

pub fn king_home(c: Color) -> Square {
    match c {
        Color::White => Square::E1,
        Color::Black => Square::E8,
    }
}

pub fn rook_home(c: Color, side: CastlingSide) -> Square {
    match (c, side) {
        (Color::White, CastlingSide::KingSide) => Square::H1,
        (Color::White, CastlingSide::QueenSide) => Square::A1,
        (Color::Black, CastlingSide::KingSide) => Square::H8,
        (Color::Black, CastlingSide::QueenSide) => Square::A8,
    }
}

pub fn castle_name(c: Color, side: CastlingSide) -> String {
    format!(
        "{} {}",
        color_name(c),
        match side {
            CastlingSide::KingSide => "kingside",
            CastlingSide::QueenSide => "queenside",
        }
    )
}

pub fn color_name(c: Color) -> &'static str {
    match c {
        Color::White => "White",
        Color::Black => "Black",
    }
}

pub fn role_name(r: Role) -> &'static str {
    match r {
        Role::Pawn => "pawn",
        Role::Knight => "knight",
        Role::Bishop => "bishop",
        Role::Rook => "rook",
        Role::Queen => "queen",
        Role::King => "king",
    }
}
