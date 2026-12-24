//! WebAssembly bindings for the Retrograde chess app.
//!
//! Every function takes plain strings / bytes and returns a JSON string, so the
//! JavaScript side only ever does `JSON.parse(wasm.fn(...))`.

use serde::Serialize;
use serde_json::{json, Value};
use shakmaty::{
    fen::Fen,
    san::{San, SanPlus},
    uci::UciMove,
    CastlingMode, Chess, Color, EnPassantMode, KnownOutcome, Outcome, Position, PositionErrorKinds,
    Role,
};
use wasm_bindgen::prelude::*;

pub const START_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// ---------------------------------------------------------------------------
// Position helpers
// ---------------------------------------------------------------------------

/// Parses a FEN into a playable position. Recoverable problems (bad castling rights,
/// bad en-passant square, extra material, odd checks) are fixed or tolerated and
/// reported as warnings; unrecoverable ones become an error message.
pub fn parse_position(fen: &str) -> Result<(Chess, Vec<String>), String> {
    let fen = fen.trim();
    let fen = if fen.is_empty() { START_FEN } else { fen };
    let parsed = complete_fen(fen);
    let setup: Fen = parsed
        .parse()
        .map_err(|e| format!("That FEN couldn't be read ({e})."))?;
    match setup.into_position::<Chess>(CastlingMode::Standard) {
        Ok(pos) => Ok((pos, vec![])),
        Err(err) => {
            let kinds = err.kinds();
            let fatal = kinds
                & (PositionErrorKinds::EMPTY_BOARD
                    | PositionErrorKinds::MISSING_KING
                    | PositionErrorKinds::TOO_MANY_KINGS
                    | PositionErrorKinds::PAWNS_ON_BACKRANK
                    | PositionErrorKinds::OPPOSITE_CHECK
                    | PositionErrorKinds::VARIANT);
            if !fatal.is_empty() {
                let mut msgs = vec![];
                if fatal.contains(PositionErrorKinds::EMPTY_BOARD) {
                    msgs.push("the board is empty");
                }
                if fatal.contains(PositionErrorKinds::MISSING_KING) {
                    msgs.push("each side needs exactly one king");
                }
                if fatal.contains(PositionErrorKinds::TOO_MANY_KINGS) {
                    msgs.push("a side has more than one king");
                }
                if fatal.contains(PositionErrorKinds::PAWNS_ON_BACKRANK) {
                    msgs.push("pawns can't stand on the first or last rank");
                }
                if fatal.contains(PositionErrorKinds::OPPOSITE_CHECK) {
                    msgs.push("the side that just moved is in check");
                }
                if msgs.is_empty() {
                    msgs.push("the position isn't legal");
                }
                let mut s = msgs.join("; ");
                if let Some(first) = s.get_mut(0..1) {
                    first.make_ascii_uppercase();
                }
                return Err(format!("{s}."));
            }
            let mut warnings = vec![];
            if kinds.contains(PositionErrorKinds::INVALID_CASTLING_RIGHTS) {
                warnings.push("Removed castling rights that don't fit where the kings and rooks stand.".to_string());
            }
            if kinds.contains(PositionErrorKinds::INVALID_EP_SQUARE) {
                warnings.push("Removed an en-passant square that isn't possible here.".to_string());
            }
            if kinds.contains(PositionErrorKinds::TOO_MUCH_MATERIAL) {
                warnings.push("There's more material than a real game can produce. You can play it, but it can't be reached from the start.".to_string());
            }
            if kinds.contains(PositionErrorKinds::IMPOSSIBLE_CHECK) {
                warnings.push("The check here can't arise in a real game. You can play it, but it can't be reached from the start.".to_string());
            }
            let pos = err
                .ignore_invalid_castling_rights()
                .or_else(|e| e.ignore_invalid_ep_square())
                .or_else(|e| e.ignore_too_much_material())
                .or_else(|e| e.ignore_impossible_check())
                .or_else(|e| e.ignore_invalid_castling_rights())
                .or_else(|e| e.ignore_invalid_ep_square())
                .or_else(|e| e.ignore_too_much_material())
                .map_err(|_| "The position isn't legal.".to_string())?;
            Ok((pos, warnings))
        }
    }
}

/// Fills in missing FEN fields so "board only" or "board + side" inputs work.
fn complete_fen(fen: &str) -> String {
    let parts: Vec<&str> = fen.split_whitespace().collect();
    let defaults = ["", "w", "-", "-", "0", "1"];
    let mut out: Vec<String> = vec![];
    for i in 0..6 {
        match parts.get(i) {
            Some(p) => out.push((*p).to_string()),
            None => out.push(defaults[i].to_string()),
        }
    }
    out.join(" ")
}

pub fn fen_of(pos: &Chess) -> String {
    Fen::from_position(pos, EnPassantMode::Legal).to_string()
}

fn color_char(c: Color) -> &'static str {
    if c == Color::White {
        "w"
    } else {
        "b"
    }
}

fn role_char(r: Role) -> char {
    r.char()
}

#[derive(Serialize)]
struct MoveOut {
    u: String,
    s: String,
    f: String,
    t: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    p: Option<char>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    c: bool,
}

fn moves_of(pos: &Chess) -> Vec<MoveOut> {
    pos.legal_moves()
        .into_iter()
        .map(|m| {
            let uci = m.to_uci(CastlingMode::Standard).to_string();
            let san = SanPlus::from_move(pos.clone(), m.clone()).to_string();
            // UI moves are dragged king->destination square (e1g1), which is the
            // standard UCI form; from/to follow it.
            let (f, t) = (uci[0..2].to_string(), uci[2..4].to_string());
            MoveOut {
                u: uci,
                s: san,
                f,
                t,
                p: m.promotion().map(role_char),
                c: m.is_capture(),
            }
        })
        .collect()
}

fn info_json(pos: &Chess, warnings: Vec<String>) -> Value {
    let outcome = match pos.outcome() {
        Outcome::Known(KnownOutcome::Decisive { winner }) => {
            json!({"kind": "checkmate", "winner": color_char(winner)})
        }
        Outcome::Known(KnownOutcome::Draw) => {
            if pos.is_stalemate() {
                json!({"kind": "stalemate"})
            } else {
                json!({"kind": "insufficient"})
            }
        }
        Outcome::Unknown => Value::Null,
    };
    let check_sq = if pos.is_check() {
        pos.board().king_of(pos.turn()).map(|s| s.to_string())
    } else {
        None
    };
    json!({
        "ok": true,
        "fen": fen_of(pos),
        "turn": color_char(pos.turn()),
        "check": check_sq,
        "legal": moves_of(pos),
        "outcome": outcome,
        "halfmoves": pos.halfmoves(),
        "fullmoves": pos.fullmoves().get(),
        "warnings": warnings,
    })
}

fn err_json(msg: impl Into<String>) -> String {
    json!({"ok": false, "error": msg.into()}).to_string()
}

/// Tries SAN first, then UCI. Accepts figurines and 0-0 castling.
fn parse_move_token(pos: &Chess, raw: &str) -> Option<shakmaty::Move> {
    let tok = normalize_move_token(raw);
    if tok.is_empty() {
        return None;
    }
    if let Ok(san) = San::from_ascii(tok.as_bytes()) {
        if let Ok(m) = san.to_move(pos) {
            return Some(m);
        }
    }
    if let Ok(uci) = tok.to_ascii_lowercase().parse::<UciMove>() {
        if let Ok(m) = uci.to_move(pos) {
            return Some(m);
        }
    }
    None
}

fn normalize_move_token(raw: &str) -> String {
    let mut s = String::new();
    for ch in raw.chars() {
        match ch {
            '♔' | '♚' => s.push('K'),
            '♕' | '♛' => s.push('Q'),
            '♖' | '♜' => s.push('R'),
            '♗' | '♝' => s.push('B'),
            '♘' | '♞' => s.push('N'),
            '♙' | '♟' => {}
            '!' | '?' | '+' | '#' | '‼' | '⁇' | '⁈' | '⁉' => {}
            '×' => s.push('x'),
            '–' | '—' => s.push('-'),
            c => s.push(c),
        }
    }
    let s = s.trim_end_matches("e.p.").trim_end_matches("ep").to_string();
    match s.as_str() {
        "0-0" | "o-o" => "O-O".into(),
        "0-0-0" | "o-o-o" => "O-O-O".into(),
        _ => s,
    }
}

fn looks_like_placement(tok: &str) -> bool {
    tok.matches('/').count() == 7
        && tok
            .chars()
            .all(|c| "pnbrqkPNBRQK12345678/".contains(c))
}

/// Strips PGN comments `{...}`, `; ...` lines, nested variations `(...)` and NAGs `$n`.
fn strip_pgn_noise(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut depth_brace = 0usize;
    let mut depth_paren = 0usize;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if depth_brace > 0 {
            if c == '}' {
                depth_brace -= 1;
            }
            continue;
        }
        match c {
            '{' => depth_brace += 1,
            '(' => depth_paren += 1,
            ')' => depth_paren = depth_paren.saturating_sub(1),
            ';' if depth_paren == 0 => {
                for c2 in chars.by_ref() {
                    if c2 == '\n' {
                        break;
                    }
                }
                out.push(' ');
            }
            '$' => {
                while chars.peek().map_or(false, |d| d.is_ascii_digit()) {
                    chars.next();
                }
                out.push(' ');
            }
            _ if depth_paren > 0 => {}
            _ => out.push(c),
        }
    }
    out
}

pub struct ParsedGame {
    pub start: Chess,
    pub start_fen: String,
    pub moves: Vec<(String, String, String)>, // (uci, san, fen after)
    pub headers: Vec<(String, String)>,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

/// Reads PGN, a bare move list (SAN or UCI, with or without move numbers),
/// a FEN alone, or a FEN followed by moves.
pub fn parse_game_text(text: &str) -> Result<ParsedGame, String> {
    let mut headers = vec![];
    let mut body = String::new();
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('[') && t.ends_with(']') {
            let inner = &t[1..t.len() - 1];
            if let Some(sp) = inner.find(char::is_whitespace) {
                let key = inner[..sp].trim().to_string();
                let val = inner[sp..].trim().trim_matches('"').to_string();
                headers.push((key, val));
            }
            continue;
        }
        body.push_str(line);
        body.push('\n');
    }
    let body = strip_pgn_noise(&body);
    let mut tokens: Vec<String> = body.split_whitespace().map(|s| s.to_string()).collect();

    // Start position: FEN header, else an embedded FEN, else the initial position.
    let mut start_fen: Option<String> = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("FEN"))
        .map(|(_, v)| v.clone());
    if start_fen.is_none() {
        if let Some(i) = tokens.iter().position(|t| looks_like_placement(t)) {
            let mut fields = vec![tokens[i].clone()];
            let mut j = i + 1;
            let checks: [fn(&str) -> bool; 5] = [
                |s| s == "w" || s == "b",
                |s| s == "-" || s.chars().all(|c| "KQkqABCDEFGHabcdefgh".contains(c)),
                |s| s == "-" || (s.len() == 2 && s.as_bytes()[0].is_ascii_lowercase()),
                |s| s.chars().all(|c| c.is_ascii_digit()),
                |s| s.chars().all(|c| c.is_ascii_digit()),
            ];
            for check in checks.iter() {
                if j < tokens.len() && check(&tokens[j]) {
                    fields.push(tokens[j].clone());
                    j += 1;
                } else {
                    break;
                }
            }
            tokens.drain(i..j);
            start_fen = Some(fields.join(" "));
        }
    }
    let (start, mut warnings) = parse_position(start_fen.as_deref().unwrap_or(START_FEN))?;
    let start_fen = fen_of(&start);

    let mut pos = start.clone();
    let mut moves = vec![];
    let mut error = None;
    for raw in tokens {
        // Drop move numbers ("12.", "12...", "12") and results.
        let mut tok = raw.as_str();
        let digits = tok.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits > 0 && tok[digits..].starts_with('.') {
            tok = tok[digits..].trim_start_matches('.');
        } else if digits == tok.len() {
            continue;
        }
        if tok.is_empty()
            || matches!(tok, "1-0" | "0-1" | "1/2-1/2" | "½-½" | "*" | "..." | "e.p.")
        {
            continue;
        }
        match parse_move_token(&pos, tok) {
            Some(m) => {
                let uci = m.to_uci(CastlingMode::Standard).to_string();
                let san = SanPlus::from_move_and_play_unchecked(&mut pos, m).to_string();
                moves.push((uci, san, fen_of(&pos)));
            }
            None => {
                let mover = if pos.turn() == Color::White { "White" } else { "Black" };
                error = Some(format!(
                    "Couldn't play “{tok}” as move {} for {mover}. Everything before it was loaded.",
                    pos.fullmoves()
                ));
                break;
            }
        }
    }
    if moves.is_empty() && error.is_none() && start_fen == fen_of(&Chess::default()) && text.trim().is_empty() {
        warnings.push("Nothing to read yet.".into());
    }
    Ok(ParsedGame { start, start_fen, moves, headers, warnings, error })
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

#[wasm_bindgen]
pub fn start_fen() -> String {
    START_FEN.to_string()
}

/// Full info about a position: normalised FEN, side to move, legal moves with SAN, check, outcome.
#[wasm_bindgen]
pub fn position_info(fen: &str) -> String {
    match parse_position(fen) {
        Ok((pos, warnings)) => info_json(&pos, warnings).to_string(),
        Err(e) => err_json(e),
    }
}

/// Plays one UCI move and returns the new position's info plus the move's SAN.
#[wasm_bindgen]
pub fn apply_uci(fen: &str, uci: &str) -> String {
    let (mut pos, _) = match parse_position(fen) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let m = match uci.parse::<UciMove>().ok().and_then(|u| u.to_move(&pos).ok()) {
        Some(m) => m,
        None => return err_json(format!("{uci} isn't legal here.")),
    };
    let san = SanPlus::from_move_and_play_unchecked(&mut pos, m).to_string();
    let mut v = info_json(&pos, vec![]);
    v["san"] = json!(san);
    v.to_string()
}

/// Converts a list of UCI moves (JSON array) from a FEN into SAN plus the FEN after each move.
#[wasm_bindgen]
pub fn replay_line(fen: &str, ucis_json: &str) -> String {
    let (mut pos, _) = match parse_position(fen) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let ucis: Vec<String> = serde_json::from_str(ucis_json).unwrap_or_default();
    let mut out = vec![];
    for u in ucis {
        let m = match u.parse::<UciMove>().ok().and_then(|x| x.to_move(&pos).ok()) {
            Some(m) => m,
            None => return json!({"ok": false, "error": format!("{u} isn't legal"), "moves": out}).to_string(),
        };
        let san = SanPlus::from_move_and_play_unchecked(&mut pos, m).to_string();
        out.push(json!({"u": u, "s": san, "fen": fen_of(&pos)}));
    }
    json!({"ok": true, "moves": out}).to_string()
}

/// Reads PGN / move lists / FEN (+ moves). See `parse_game_text`.
#[wasm_bindgen]
pub fn parse_game(text: &str) -> String {
    match parse_game_text(text) {
        Ok(g) => {
            let moves: Vec<Value> = g
                .moves
                .iter()
                .map(|(u, s, f)| json!({"u": u, "s": s, "fen": f}))
                .collect();
            let final_fen = g.moves.last().map(|m| m.2.clone()).unwrap_or_else(|| g.start_fen.clone());
            let headers: serde_json::Map<String, Value> =
                g.headers.into_iter().map(|(k, v)| (k, Value::String(v))).collect();
            let _ = &g.start;
            json!({
                "ok": true,
                "start_fen": g.start_fen,
                "final_fen": final_fen,
                "moves": moves,
                "headers": headers,
                "warnings": g.warnings,
                "error": g.error,
            })
            .to_string()
        }
        Err(e) => err_json(e),
    }
}

/// Builds a PGN from a start FEN and a JSON array of UCI moves.
#[wasm_bindgen]
pub fn to_pgn(start: &str, ucis_json: &str, event: &str) -> String {
    let (mut pos, _) = match parse_position(start) {
        Ok(p) => p,
        Err(_) => return String::new(),
    };
    let start_fen = fen_of(&pos);
    let standard = start_fen == START_FEN;
    let ucis: Vec<String> = serde_json::from_str(ucis_json).unwrap_or_default();
    let mut pgn = String::new();
    let ev = if event.is_empty() { "Retrograde" } else { event };
    pgn.push_str(&format!("[Event \"{}\"]\n", ev.replace('"', "'")));
    if !standard {
        pgn.push_str("[SetUp \"1\"]\n");
        pgn.push_str(&format!("[FEN \"{start_fen}\"]\n"));
    }
    pgn.push('\n');
    let mut line = String::new();
    let mut first = true;
    for u in ucis {
        let m = match u.parse::<UciMove>().ok().and_then(|x| x.to_move(&pos).ok()) {
            Some(m) => m,
            None => break,
        };
        let num = pos.fullmoves().get();
        let white = pos.turn() == Color::White;
        let san = SanPlus::from_move_and_play_unchecked(&mut pos, m).to_string();
        let piece = if white {
            format!("{num}. {san}")
        } else if first {
            format!("{num}... {san}")
        } else {
            san
        };
        first = false;
        if line.len() + piece.len() + 1 > 78 {
            pgn.push_str(line.trim_end());
            pgn.push('\n');
            line.clear();
        }
        line.push_str(&piece);
        line.push(' ');
    }
    line.push('*');
    pgn.push_str(&line);
    pgn.push('\n');
    pgn
}

// ----- retrograde solver ------------------------------------------------------

#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_check(start_fen: &str, target_fen: &str, opts_json: &str) -> String {
    let opts: retro::MatchOptions = serde_json::from_str(opts_json).unwrap_or_default();
    let start = if start_fen.trim().is_empty() { None } else { Some(start_fen) };
    match retro::check_reachability(start, target_fen, &opts) {
        Ok(r) => json!({"ok": true, "reachability": r}).to_string(),
        Err(e) => err_json(e),
    }
}

/// Runs the solver. `progress` is called with a JSON string of `ProgressInfo`;
/// if it returns `false` the search stops early.
#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_solve(req_json: &str, progress: &js_sys::Function) -> String {
    let req: retro::SolveRequest = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("Bad request: {e}")),
    };
    let this = JsValue::NULL;
    let mut cb = |p: &retro::ProgressInfo| -> bool {
        let s = serde_json::to_string(p).unwrap_or_default();
        match progress.call1(&this, &JsValue::from_str(&s)) {
            Ok(v) => v.as_bool().unwrap_or(true),
            Err(_) => true,
        }
    };
    match retro::solve(&req, &mut cb) {
        Ok(rep) => json!({"ok": true, "report": rep}).to_string(),
        Err(e) => err_json(e),
    }
}

/// Lower bounds (plies to the target) after each legal move of `fen`. Used by the guided search.
#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_children(fen: &str, target_fen: &str, opts_json: &str) -> String {
    let opts: retro::MatchOptions = serde_json::from_str(opts_json).unwrap_or_default();
    match retro::children_bounds(fen, target_fen, &opts) {
        Ok(c) => json!({"ok": true, "children": c}).to_string(),
        Err(e) => err_json(e),
    }
}

/// Can `target` be reached from `fen` within `max_plies`? verdict "yes" / "no" / "unknown".
#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_feasible(fen: &str, target_fen: &str, max_plies: u32, opts_json: &str, node_limit: f64) -> String {
    let opts: retro::MatchOptions = serde_json::from_str(opts_json).unwrap_or_default();
    match retro::feasible_within(fen, target_fen, max_plies, &opts, node_limit.max(1.0) as u64) {
        Ok(f) => json!({"ok": true, "feasibility": f}).to_string(),
        Err(e) => err_json(e),
    }
}

// ----- image reader ----------------------------------------------------------

#[cfg(feature = "vision")]
#[wasm_bindgen]
pub fn vision_detect(data: &[u8], width: u32, height: u32) -> String {
    if data.len() < (width as usize) * (height as usize) * 4 {
        return err_json("Image data is too short.");
    }
    let img = vision::RgbaImage { width, height, data };
    match vision::detect_board(&img) {
        Some((quad, conf)) => json!({"ok": true, "quad": quad, "confidence": conf}).to_string(),
        None => json!({"ok": true, "quad": null, "confidence": 0.0}).to_string(),
    }
}

#[cfg(feature = "vision")]
#[wasm_bindgen]
pub fn vision_read(data: &[u8], width: u32, height: u32, opts_json: &str) -> String {
    if data.len() < (width as usize) * (height as usize) * 4 {
        return err_json("Image data is too short.");
    }
    let opts: vision::ReadOptions = match serde_json::from_str(opts_json) {
        Ok(o) => o,
        Err(e) => return err_json(format!("Bad options: {e}")),
    };
    let img = vision::RgbaImage { width, height, data };
    match vision::read_board(&img, &opts) {
        Ok(r) => json!({"ok": true, "result": r}).to_string(),
        Err(e) => err_json(e),
    }
}

#[cfg(feature = "vision")]
#[wasm_bindgen]
pub fn vision_learn(
    data: &[u8],
    width: u32,
    height: u32,
    quad_json: &str,
    white_at_bottom: bool,
    placement: &str,
    source: &str,
    prev_json: &str,
) -> String {
    if data.len() < (width as usize) * (height as usize) * 4 {
        return err_json("Image data is too short.");
    }
    let quad: vision::Quad = match serde_json::from_str(quad_json) {
        Ok(q) => q,
        Err(e) => return err_json(format!("Bad outline: {e}")),
    };
    let source = if source == "photo" { vision::Source::Photo } else { vision::Source::Screenshot };
    let prev: Option<vision::Learned> = serde_json::from_str(prev_json).ok();
    let img = vision::RgbaImage { width, height, data };
    match vision::learn(&img, &quad, white_at_bottom, placement, source, prev) {
        Ok(l) => json!({"ok": true, "learned": l}).to_string(),
        Err(e) => err_json(e),
    }
}

#[wasm_bindgen]
pub fn features() -> String {
    json!({
        "retro": cfg!(feature = "retro"),
        "vision": cfg!(feature = "vision"),
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pgn_with_noise() {
        let pgn = "[Event \"x\"]\n[White \"a\"]\n\n1. e4 {best by test} e5 2. Nf3 (2. f4 exf4) Nc6 $1 3. Bb5 a6!? 4. Ba4 1-0";
        let g = parse_game_text(pgn).unwrap();
        assert_eq!(g.moves.len(), 7);
        assert!(g.error.is_none());
        assert_eq!(g.moves[6].1, "Ba4");
    }

    #[test]
    fn parses_fen_plus_moves_and_figurines() {
        let t = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3 ♗b5 a6 0-0";
        let g = parse_game_text(t).unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        assert_eq!(g.moves.len(), 3);
        assert_eq!(g.moves[2].1, "O-O");
    }

    #[test]
    fn parses_uci_list_and_reports_bad_move() {
        let g = parse_game_text("e2e4 e7e5 g1f3 Qxz9").unwrap();
        assert_eq!(g.moves.len(), 3);
        assert!(g.error.is_some());
    }

    #[test]
    fn tolerates_bad_castling() {
        let (pos, w) = parse_position("4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1").unwrap();
        assert!(!w.is_empty());
        assert_eq!(fen_of(&pos), "4k3/8/8/8/8/8/8/4K3 w - - 0 1");
        assert!(parse_position("8/8/8/8/8/8/8/4K3 w - - 0 1").is_err());
    }

    #[test]
    fn pgn_roundtrip() {
        let p = to_pgn(START_FEN, "[\"e2e4\",\"e7e5\",\"e1e2\"]", "");
        assert!(p.contains("1. e4 e5 2. Ke2 *"), "{p}");
    }
}
