use serde::Serialize;
use serde_json::{json, Value};
use shakmaty::{
    fen::Fen,
    san::SanPlus,
    uci::UciMove,
    CastlingMode, Chess, Color, EnPassantMode, KnownOutcome, Outcome, Position, PositionErrorKinds,
    Role,
};
use wasm_bindgen::prelude::*;

mod keys;
mod reader;

pub const START_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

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

fn looks_like_placement(tok: &str) -> bool {
    tok.matches('/').count() == 7
        && tok
            .chars()
            .all(|c| "pnbrqkPNBRQK12345678/".contains(c))
}

fn header_line(t: &str) -> Option<(String, String)> {
    let inner = t.strip_prefix('[')?.strip_suffix(']')?.trim();
    let sp = inner.find(char::is_whitespace)?;
    let key = &inner[..sp];
    let val = inner[sp..].trim();
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') || !val.starts_with('"') || !val.ends_with('"') || val.len() < 2 {
        return None;
    }
    Some((key.to_string(), val[1..val.len() - 1].to_string()))
}

fn strip_pgn_noise(text: &str, pgn: bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut depth_brace = 0usize;
    let mut depth_paren = 0usize;
    let mut depth_square = 0usize;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if depth_brace > 0 {
            if c == '}' {
                depth_brace -= 1;
            }
            continue;
        }
        if depth_square > 0 {
            if c == ']' {
                depth_square -= 1;
            }
            continue;
        }
        match c {
            '{' => depth_brace += 1,
            '[' => depth_square += 1,
            '(' => depth_paren += 1,
            ')' => depth_paren = depth_paren.saturating_sub(1),
            ';' if pgn && depth_paren == 0 => {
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
    pub moves: Vec<(String, String, String)>,
    pub headers: Vec<(String, String)>,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

pub fn parse_game_text(text: &str) -> Result<ParsedGame, String> {
    let mut headers = vec![];
    let mut body = String::new();
    let mut more_games = false;
    for line in text.lines() {
        let t = line.trim();
        if let Some(h) = header_line(t) {
            if !strip_pgn_noise(&body, true).trim().is_empty() {
                more_games = true;
                break;
            }
            headers.push(h);
            continue;
        }
        body.push_str(line);
        body.push('\n');
    }
    let body = strip_pgn_noise(&body, !headers.is_empty());
    let mut tokens: Vec<String> = body.split_whitespace().map(|s| s.to_string()).collect();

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

    let items = reader::items_of(&tokens.join(" "));
    let reading = reader::read(&start, &items);
    let mut pos = start.clone();
    let mut moves = vec![];
    let mut error = None;
    let mut guessed = vec![];
    let mut fixed = 0;
    let mut inferred = 0;
    for (m, kind, item) in &reading.steps {
        let number = pos.fullmoves().get();
        let white = pos.turn() == Color::White;
        let uci = m.to_uci(CastlingMode::Standard).to_string();
        let san = SanPlus::from_move_and_play_unchecked(&mut pos, *m).to_string();
        if reading.bare && san.starts_with(['K', 'Q', 'R', 'B', 'N']) {
            inferred += 1;
        }
        if *kind >= reader::GUESSED {
            if let Some(reader::Item::Token(t)) = items.get(*item) {
                guessed.push(format!("{number}{} {t} as {san}", if white { "." } else { "…" }));
            }
        } else if *kind == reader::FIXED {
            fixed += 1;
        }
        moves.push((uci, san, fen_of(&pos)));
    }
    if let Some(b) = reading.blocked {
        let shown_token = match items.get(b) {
            Some(reader::Item::Token(t)) => {
                let (seq, reached, _) = reader::split_glued(&pos, t);
                for m in seq {
                    let uci = m.to_uci(CastlingMode::Standard).to_string();
                    let san = SanPlus::from_move_and_play_unchecked(&mut pos, m).to_string();
                    moves.push((uci, san, fen_of(&pos)));
                }
                let rest = &t[reached..];
                let shown: String = rest.chars().take(14).collect();
                let more = if rest.chars().count() > 14 { "…" } else { "" };
                format!("{shown}{more}")
            }
            _ => String::new(),
        };
        let mover = if pos.turn() == Color::White { "White" } else { "Black" };
        error = Some(if shown_token.is_empty() {
            format!("Couldn't read the moves after move {} for {mover}. Everything before it was loaded.", pos.fullmoves())
        } else {
            format!(
                "Couldn't play “{shown_token}” as move {} for {mover}. Everything before it was loaded.",
                pos.fullmoves()
            )
        });
    }
    if !reading.skipped.is_empty() {
        let list: Vec<String> = reading
            .skipped
            .iter()
            .filter_map(|k| match items.get(*k) {
                Some(reader::Item::Token(t)) => Some(format!("“{}”", t.chars().take(16).collect::<String>())),
                _ => None,
            })
            .take(4)
            .collect();
        warnings.push(format!("Skipped {} that didn't fit as a move: {}.", if list.len() == 1 { "a bit of text" } else { "some text" }, list.join(", ")));
    }
    if reading.numbers_ignored {
        warnings.push("The move numbers in the text didn't fit the moves, so they were ignored.".into());
    }
    if reading.bare && inferred > 0 {
        warnings.push(format!(
            "The piece letters were missing (some sites copy their piece icons as nothing), so {inferred} move{} matched to the board by which piece could make {}. Where two pieces could, the likelier one was picked: check the moves before trusting the review.",
            if inferred == 1 { " was" } else { "s were" },
            if inferred == 1 { "it" } else { "them" }
        ));
    } else if !guessed.is_empty() {
        let shown: Vec<String> = guessed.iter().take(3).cloned().collect();
        warnings.push(format!(
            "{} didn't quite fit the board and {} read as the nearest legal move: {}{}.",
            if guessed.len() == 1 { "One move".to_string() } else { format!("{} moves", guessed.len()) },
            if guessed.len() == 1 { "was" } else { "were" },
            shown.join(", "),
            if guessed.len() > 3 { ", …" } else { "" }
        ));
    }
    if fixed > 0 && moves.len() > 0 {
        warnings.push(format!("Read {fixed} move{} written another way (lower-case or other-language piece letters, long notation, a missing or extra x).", if fixed == 1 { "" } else { "s" }));
    }
    if moves.is_empty() && error.is_none() && start_fen == fen_of(&Chess::default()) && text.trim().is_empty() {
        warnings.push("Nothing to read yet.".into());
    }
    if more_games {
        warnings.push("This PGN holds more than one game; the first was loaded.".into());
    }
    Ok(ParsedGame { start, start_fen, moves, headers, warnings, error })
}

#[wasm_bindgen]
pub fn start_fen() -> String {
    START_FEN.to_string()
}

#[wasm_bindgen]
pub fn position_info(fen: &str) -> String {
    match parse_position(fen) {
        Ok((pos, warnings)) => info_json(&pos, warnings).to_string(),
        Err(e) => err_json(e),
    }
}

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
    let ev: String = ev.chars().map(|c| if c == '"' { '\'' } else if c.is_control() || c == '\\' { ' ' } else { c }).collect();
    pgn.push_str(&format!("[Event \"{}\"]\n", ev.trim()));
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

#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_children(fen: &str, target_fen: &str, opts_json: &str) -> String {
    let opts: retro::MatchOptions = serde_json::from_str(opts_json).unwrap_or_default();
    match retro::children_bounds(fen, target_fen, &opts) {
        Ok(c) => json!({"ok": true, "children": c}).to_string(),
        Err(e) => err_json(e),
    }
}

#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_bounds(fen: &str, target_fen: &str, opts_json: &str) -> String {
    let opts: retro::MatchOptions = serde_json::from_str(opts_json).unwrap_or_default();
    match retro::position_bounds(fen, target_fen, &opts) {
        Ok(b) => json!({"ok": true, "bounds": b}).to_string(),
        Err(e) => err_json(e),
    }
}

#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_complete(fen: &str, target_fen: &str, max_plies: u32, opts_json: &str, width: u32, max_width: u32, time_ms: f64) -> String {
    let opts: retro::MatchOptions = serde_json::from_str(opts_json).unwrap_or_default();
    match retro::complete_within(fen, target_fen, max_plies, &opts, width as usize, max_width as usize, time_ms.max(1.0) as u64) {
        Ok(f) => json!({"ok": true, "feasibility": f}).to_string(),
        Err(e) => err_json(e),
    }
}

#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_feasible(fen: &str, target_fen: &str, max_plies: u32, opts_json: &str, node_limit: f64) -> String {
    let opts: retro::MatchOptions = serde_json::from_str(opts_json).unwrap_or_default();
    match retro::feasible_within(fen, target_fen, max_plies, &opts, node_limit.max(1.0) as u64) {
        Ok(f) => json!({"ok": true, "feasibility": f}).to_string(),
        Err(e) => err_json(e),
    }
}

#[cfg(feature = "retro")]
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn retro_graph(fen: &str, target_fen: &str, min_plies: u32, max_plies: u32, opts_json: &str, max_positions: u32, node_limit: f64, time_ms: f64) -> String {
    let opts: retro::MatchOptions = serde_json::from_str(opts_json).unwrap_or_default();
    match retro::completion_graph(fen, target_fen, min_plies, max_plies, &opts, max_positions as usize, node_limit.max(1.0) as u64, time_ms.max(1.0) as u64) {
        Ok(g) => json!({"ok": true, "graph": g}).to_string(),
        Err(e) => err_json(e),
    }
}

#[cfg(feature = "retro")]
#[wasm_bindgen]
pub fn retro_unmoves(fen: &str) -> String {
    match retro::predecessors(fen) {
        Ok(p) => json!({"ok": true, "preds": p}).to_string(),
        Err(e) => err_json(e),
    }
}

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
        "keys": true,
    })
    .to_string()
}

#[wasm_bindgen]
pub fn key_public(sk: &str) -> String {
    keys::public(sk)
}

#[wasm_bindgen]
pub fn key_sign(sk: &str, msg: &str, aux: &str) -> String {
    keys::sign(sk, msg, aux)
}

#[wasm_bindgen]
pub fn key_verify(pk: &str, msg: &str, sig: &str) -> bool {
    keys::verify(pk, msg, sig)
}

#[wasm_bindgen]
pub fn key_shared(sk: &str, pk: &str) -> String {
    keys::shared(sk, pk)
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
    fn reads_long_notation_with_castling() {
        let text = "e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1g1 f8c5 d2d3 e8h8";
        let g = parse_game_text(text).unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        assert_eq!(sans(text), vec!["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "O-O", "Bc5", "d3", "O-O"]);
        assert!(!g.warnings.iter().any(|w| w.contains("piece letters were missing")), "{:?}", g.warnings);
        let long = "d2d4 d7d5 c1f4 c8f5 b1c3 b8c6 d1d2 d8d7 e1c1 e8c8";
        assert!(parse_game_text(long).unwrap().error.is_none());
        assert_eq!(sans(long).iter().filter(|m| m.as_str() == "O-O-O").count(), 2);
    }

    #[test]
    fn tolerates_bad_castling() {
        let (pos, w) = parse_position("4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1").unwrap();
        assert!(!w.is_empty());
        assert_eq!(fen_of(&pos), "4k3/8/8/8/8/8/8/4K3 w - - 0 1");
        assert!(parse_position("8/8/8/8/8/8/8/4K3 w - - 0 1").is_err());
    }

    #[test]
    fn reads_the_first_game_of_several() {
        let pgn = "[Event \"One\"]\n\n1. e4 (1. Nf3 g6) 1... c5 2. Nf3 *\n\n\n[Event \"Two\"]\n\n1. d4 d5 *\n";
        let g = parse_game_text(pgn).unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        assert_eq!(g.moves.len(), 3);
        assert!(g.warnings.iter().any(|w| w.contains("more than one game")));
        assert!(g.headers.iter().any(|(k, v)| k == "Event" && v == "One"));
    }

    #[test]
    fn reads_moves_written_without_spaces() {
        let t = "1.e4c52.Nf3e63.Nc3a64.d4cxd45.Nxd4Qc76.g3d67.Bg2Nd78.O-ONgf69.f4Be710.a4O-O11.g4Rb812.g5Ne813.Qh5Nc514.f5e515.Nd5Qd816.f6exd417.fxe7Qd718.exf8=Q+Kxf819.Qxh7Qg420.";
        let g = parse_game_text(t).unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        assert_eq!(g.moves.len(), 38);
        assert_eq!(g.moves[34].1, "exf8=Q+");
        assert_eq!(g.moves[37].1, "Qg4");
        let g = parse_game_text("1.e4e5 2.Nf3Nc6 3.Bb5a6 4.0-0Nf6 1-0").unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        assert_eq!(g.moves.len(), 8);
        let g = parse_game_text("e2e4e7e5g1f3").unwrap();
        assert_eq!(g.moves.len(), 3);
        let g = parse_game_text("1.e4e52.Nf3Qz94.d4").unwrap();
        assert_eq!(g.moves.len(), 3);
        assert!(g.error.as_deref().unwrap_or("").contains("Qz94.d4"), "{:?}", g.error);
    }

    fn sans(t: &str) -> Vec<String> {
        let g = parse_game_text(t).unwrap();
        assert!(g.error.is_none(), "{t:?}: {:?}", g.error);
        g.moves.iter().map(|m| m.1.clone()).collect()
    }

    #[test]
    fn reads_messy_move_lists() {
        let want = sans("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O");
        assert_eq!(want.len(), 16);
        for t in [
            "1.\ne4\n0:59\ne5\n0:58\n2.\nNf3\n0:57\nNc6\n0:55\n3.\nBb5\na6\n4.\nBa4\nNf6\n5.\nO-O\nBe7\n6.\nRe1\nb5\n7.\nBb3\nd6\n8.\nc3\nO-O",
            "1 e4 e5 2 Nf3 Nc6 3 Bb5 a6 4 Ba4 Nf6 5 O-O Be7 6 Re1 b5 7 Bb3 d6 8 c3 O-O",
            "e2-e4 e7-e5 Ng1-f3 Nb8-c6 Bf1-b5 a7-a6 Bb5-a4 Ng8-f6 0-0 Bf8-e7 Rf1-e1 b7-b5 Ba4-b3 d7-d6 c2-c3 0-0",
            "1. e4 e5 2. nf3 nc6 3. bb5 a6 4. ba4 nf6 5. o-o be7 6. re1 b5 7. bb3 d6 8. c3 o-o",
            "1. e4 e5 2. Sf3 Sc6 3. Lb5 a6 4. La4 Sf6 5. 0-0 Le7 6. Te1 b5 7. Lb3 d6 8. c3 0-0",
            "1. e4 (+0.3) e5 2. Nf3 Book Nc6 Book 3. Bb5 Best a6 +0.25 4. Ba4 3s Nf6 2.1s 5. O-O! Be7 6. Re1 b5 7. Bb3 d6 8. c3 OO",
            "1.e4 1...e5 2.Nf3 2...Nc6 3.Bb5 3...a6 4.Ba4 4…Nf6 5.O-O 5...Be7 6.Re1 6...b5 7.Bb3 7...d6 8.c3 8...O-O",
            "e4, e5, Nf3, Nc6, Bb5, a6, Ba4, Nf6, O-O, Be7, Re1, b5, Bb3, d6, c3, O-O",
            "1. e4 {[%clk 0:10:00]} e5 {[%clk 0:10:00]}\n[%clk 0:09:58]\n2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O",
            "TomatoSpaghetto vs Someone 1-0 2024.10.05\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 1-0 more words",
            "1. E4 E5 2. Nf3 Nc6 3. Bb5 A6 4. Ba4 Nf6 5. O-O Be7 6. Re1 B5 7. Bb3 D6 8. C3 O-O",
        ] {
            assert_eq!(sans(t), want, "{t:?}");
        }
    }

    #[test]
    fn reads_moves_without_piece_letters() {
        let g = parse_game_text("1. e4 e5 2. f3 c6 3. b5 a6 4. a4 f6 5. O-O e7 6. e1 b5 7. b3 d6 8. c3 O-O").unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        let got: Vec<&str> = g.moves.iter().map(|m| m.1.as_str()).collect();
        assert_eq!(got[..13], ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Be7", "Re1", "b5", "Bb3"]);
        assert_eq!(got.len(), 16);
        let g = parse_game_text("1. e4 e5 2. c4 c6 3. h5 f6 4. xf7#").unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        assert_eq!(g.moves.last().unwrap().1, "Qxf7#");
    }

    #[test]
    fn reads_missing_captures_and_promotions() {
        assert_eq!(sans("1. e4 d5 2. ed5 Qd5 3. Nc3 Qa5"), vec!["e4", "d5", "exd5", "Qxd5", "Nc3", "Qa5"]);
        assert_eq!(sans("8/P7/8/8/8/8/8/k6K w - - 0 1 a8"), vec!["a8=Q+"]);
        assert_eq!(sans("8/P7/8/8/8/8/8/k6K w - - 0 1 a8N"), vec!["a8=N"]);
        assert_eq!(sans("8/P7/8/8/8/8/8/k6K w - - 0 1 a7a8r"), vec!["a8=R+"]);
    }

    #[test]
    fn reads_a_game_with_its_piece_letters_lost() {
        let full = "1.e4c52.Nf3e63.Nc3a64.d4cxd45.Nxd4Qc76.g3d67.Bg2Nd78.O-ONgf69.f4Be710.a4O-O11.g4Rb812.g5Ne813.Qh5Nc514.f5e515.Nd5Qd816.f6exd417.fxe7Qd718.exf8=Q+Kxf819.Qxh7Qg4";
        let want = sans(full);
        let bare: Vec<String> = want.iter().map(|m| m.trim_start_matches(['K', 'Q', 'R', 'B', 'N']).to_string()).collect();
        let text = bare.chunks(2).enumerate().map(|(i, c)| format!("{}. {}", i + 1, c.join(" "))).collect::<Vec<_>>().join(" ");
        let g = parse_game_text(&text).unwrap();
        assert!(g.error.is_none(), "{text}: {:?}", g.error);
        let got: Vec<String> = g.moves.iter().map(|m| m.1.clone()).collect();
        assert_eq!(got.len(), want.len());
        let same = got.iter().zip(&want).filter(|(a, b)| a == b).count();
        assert!(same + 2 >= want.len(), "{got:?}");
        let again: Vec<String> = got.iter().map(|m| m.trim_start_matches(['K', 'Q', 'R', 'B', 'N']).to_string()).collect();
        assert_eq!(again, bare);
        assert!(g.warnings.iter().any(|w| w.contains("piece letters were missing")), "{:?}", g.warnings);
    }

    #[test]
    fn skips_junk_but_stops_at_a_wrong_move() {
        let g = parse_game_text("1. e4 e5 2. Nf3 e4ever Nc6 3. Bb5 a6").unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        assert_eq!(g.moves.len(), 6);
        assert!(g.warnings.iter().any(|w| w.contains("e4ever")), "{:?}", g.warnings);
        let g = parse_game_text("1. e4 e5 2. Nf3 Nc6 3. Bb5 Bxe9 4. Ba4 Nf6 5. O-O Be7").unwrap();
        assert_eq!(g.moves.len(), 5, "{:?}", g.moves);
        assert!(g.error.as_deref().unwrap_or("").contains("Bxe9"), "{:?}", g.error);
        let g = parse_game_text("1. e4 2. e5 3. Nf3 4. Nc6").unwrap();
        assert!(g.error.is_none(), "{:?}", g.error);
        assert_eq!(g.moves.len(), 4);
        assert!(g.warnings.iter().any(|w| w.contains("move numbers")), "{:?}", g.warnings);
    }

    #[test]
    fn pgn_roundtrip() {
        let p = to_pgn(START_FEN, "[\"e2e4\",\"e7e5\",\"e1e2\"]", "");
        assert!(p.contains("1. e4 e5 2. Ke2 *"), "{p}");
    }
}
