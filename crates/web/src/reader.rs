use shakmaty::{zobrist::Zobrist64, CastlingSide, Chess, Color, EnPassantMode, File, Move, Position, Rank, Role};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    Number { n: u32, black: bool },
    Token(String),
    End,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Who {
    Role(Role),
    Pieces,
    Any,
}

#[derive(Clone, Copy, Debug)]
struct Pat {
    who: Who,
    file: Option<File>,
    rank: Option<Rank>,
    capture: Option<bool>,
    to_file: File,
    to_rank: Option<Rank>,
    promo: Option<Role>,
}

pub const EXACT: u8 = 0;
pub const FIXED: u8 = 1;
pub const GUESSED: u8 = 2;

fn is_result(t: &str) -> bool {
    matches!(t, "1-0" | "0-1" | "1/2-1/2" | "½-½" | "*" | "½" | "0.5-0.5")
}

pub fn castle_side(t: &str) -> Option<CastlingSide> {
    let c: String = t
        .chars()
        .filter(|c| !matches!(c, '-' | '+' | '#' | '!' | '?' | '.'))
        .map(|c| match c {
            '0' | 'o' => 'O',
            c => c,
        })
        .collect();
    match c.as_str() {
        "OO" => Some(CastlingSide::KingSide),
        "OOO" => Some(CastlingSide::QueenSide),
        _ => None,
    }
}

fn is_noise(t: &str) -> bool {
    if t.chars().all(|c| c.is_ascii_digit() || "+-=.:,/%#()[]{}'\"±∓⩲⩱∞□!?‼⁇⁈⁉…<>~^_*".contains(c)) {
        return true;
    }
    let s = t.trim_start_matches(['+', '-']);
    let num = s.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let unit = &s[num.len()..];
    if !num.is_empty()
        && num.chars().all(|c| c.is_ascii_digit() || c == '.' || c == ':')
        && matches!(unit, "s" | "sec" | "secs" | "m" | "min" | "mins" | "h" | "ms" | "cp")
    {
        return true;
    }
    let mate = s.trim_start_matches(['#', 'M']).trim_start_matches(['+', '-']);
    mate.len() < s.len() && !mate.is_empty() && mate.chars().all(|c| c.is_ascii_digit())
}

pub fn items_of(body: &str) -> Vec<Item> {
    let text: String = body
        .chars()
        .map(|c| match c {
            ',' | ';' | '|' | '·' | '•' | '\u{a0}' | '\u{2009}' | '\u{202f}' | '\u{3000}' => ' ',
            '–' | '—' | '−' | '‐' | '‑' => '-',
            c => c,
        })
        .collect();
    let raw: Vec<&str> = text.split_whitespace().collect();
    let mut out = vec![];
    let mut k = 0;
    while k < raw.len() {
        let mut t = raw[k];
        k += 1;
        if is_result(t) {
            let moved = out.iter().any(|x| matches!(x, Item::Token(w) if has_square(&clean(w)) || castle_side(w).is_some()));
            if moved {
                out.push(Item::End);
                break;
            }
            continue;
        }
        let digits = t.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits > 0 && digits <= 3 {
            let rest = &t[digits..];
            let dots_len: usize = rest.chars().take_while(|c| *c == '.' || *c == '…').map(|c| c.len_utf8()).sum();
            if dots_len > 0 {
                let dots = &rest[..dots_len];
                let after = &rest[dots_len..];
                if !after.starts_with(|c: char| c.is_ascii_digit()) {
                    let n: u32 = t[..digits].parse().unwrap_or(0);
                    let mut black = dots.contains('…') || dots.len() >= 2;
                    if after.is_empty() && k < raw.len() && matches!(raw[k], "..." | "…" | "..") {
                        black = true;
                        k += 1;
                    }
                    if n > 0 {
                        out.push(Item::Number { n, black });
                    }
                    if after.is_empty() {
                        continue;
                    }
                    t = after;
                }
            }
        }
        if castle_side(t).is_some() {
            out.push(Item::Token(t.to_string()));
            continue;
        }
        if is_noise(t) {
            continue;
        }
        out.push(Item::Token(t.to_string()));
    }
    out
}

pub fn clean(raw: &str) -> String {
    let mut s = String::new();
    for ch in raw.chars() {
        match ch {
            '♔' | '♚' => s.push('K'),
            '♕' | '♛' => s.push('Q'),
            '♖' | '♜' => s.push('R'),
            '♗' | '♝' => s.push('B'),
            '♘' | '♞' => s.push('N'),
            '♙' | '♟' => {}
            '×' | ':' => s.push('x'),
            '–' | '—' | '−' | '‐' | '‑' => s.push('-'),
            '/' => s.push('='),
            c if c.is_ascii_alphanumeric() || c == '-' || c == '=' => s.push(c),
            _ => {}
        }
    }
    for suffix in ["ep", "mate", "dblch", "ch"] {
        if s.len() > suffix.len() + 1 && s.ends_with(suffix) {
            let head = &s[..s.len() - suffix.len()];
            if head.ends_with(|c: char| c.is_ascii_digit() || "QRBNqrbn".contains(c)) {
                s.truncate(head.len());
                break;
            }
        }
    }
    s.trim_matches(['-', '=']).to_string()
}

fn file_of(c: char) -> Option<File> {
    if ('a'..='h').contains(&c) {
        File::from_char(c)
    } else {
        None
    }
}

fn rank_of(c: char) -> Option<Rank> {
    if ('1'..='8').contains(&c) {
        Rank::from_char(c)
    } else {
        None
    }
}

pub fn has_square(s: &str) -> bool {
    let cs: Vec<char> = s.chars().collect();
    cs.windows(2).any(|w| file_of(w[0]).is_some() && rank_of(w[1]).is_some())
}

fn role_letter(c: char) -> Option<(Role, u8)> {
    Some(match c {
        'K' => (Role::King, EXACT),
        'Q' => (Role::Queen, EXACT),
        'R' => (Role::Rook, EXACT),
        'B' => (Role::Bishop, EXACT),
        'N' => (Role::Knight, EXACT),
        'k' => (Role::King, FIXED),
        'q' => (Role::Queen, FIXED),
        'r' => (Role::Rook, FIXED),
        'n' => (Role::Knight, FIXED),
        'S' | 's' | 'C' | 'J' => (Role::Knight, FIXED),
        'L' | 'l' | 'F' | 'A' | 'G' => (Role::Bishop, FIXED),
        'T' | 't' | 'V' | 'W' => (Role::Rook, FIXED),
        'D' | 'H' => (Role::Queen, FIXED),
        'P' | 'p' => (Role::Pawn, FIXED),
        _ => return None,
    })
}

fn promo_letter(c: char) -> Option<Role> {
    Some(match c.to_ascii_uppercase() {
        'Q' | 'D' | 'H' => Role::Queen,
        'R' | 'T' => Role::Rook,
        'B' | 'L' | 'F' => Role::Bishop,
        'N' | 'S' | 'C' => Role::Knight,
        _ => return None,
    })
}

fn tail(cs: &[char], promo: Option<Role>, who: Who) -> Option<Pat> {
    let n = cs.len();
    if n == 0 {
        return None;
    }
    let (to_file, to_rank, mut rest) = if n >= 2 && file_of(cs[n - 2]).is_some() && rank_of(cs[n - 1]).is_some() {
        (file_of(cs[n - 2])?, rank_of(cs[n - 1]), &cs[..n - 2])
    } else if who == Who::Role(Role::Pawn) && file_of(cs[n - 1]).is_some() && n >= 2 {
        (file_of(cs[n - 1])?, None, &cs[..n - 1])
    } else {
        return None;
    };
    let mut capture = Some(false);
    if let Some(&c) = rest.last() {
        if c == 'x' {
            capture = Some(true);
            rest = &rest[..rest.len() - 1];
        } else if c == '-' {
            capture = None;
            rest = &rest[..rest.len() - 1];
        }
    }
    let (mut file, mut rank) = (None, None);
    match rest.len() {
        0 => {}
        1 => {
            if let Some(f) = file_of(rest[0]) {
                file = Some(f);
            } else if let Some(r) = rank_of(rest[0]) {
                rank = Some(r);
            } else {
                return None;
            }
        }
        2 => {
            file = Some(file_of(rest[0])?);
            rank = Some(rank_of(rest[1])?);
        }
        _ => return None,
    }
    if to_rank.is_none() && (file.is_none() || rank.is_some() || capture != Some(true)) {
        return None;
    }
    let who = if who == Who::Role(Role::Pawn) && file.is_some() && rank.is_some() { Who::Any } else { who };
    Some(Pat { who, file, rank, capture, to_file, to_rank, promo })
}

fn pats(s: &str, bare: bool) -> Vec<(Pat, u8)> {
    let mut cs: Vec<char> = s.chars().collect();
    let mut promo = None;
    let n = cs.len();
    if n >= 3 {
        if let Some(r) = promo_letter(cs[n - 1]) {
            let mut j = n - 1;
            if cs[j - 1] == '=' {
                j -= 1;
            }
            if j >= 2 && matches!(cs[j - 1], '1' | '8') && file_of(cs[j - 2]).is_some() {
                promo = Some(r);
                cs.truncate(j);
            }
        }
    }
    cs.retain(|c| *c != '=');
    let mut out: Vec<(Pat, u8)> = vec![];
    if cs.is_empty() {
        return out;
    }
    let c0 = cs[0];
    let bare_kind = if bare { EXACT } else { GUESSED };
    let pawnish = |cs: &[char], kind: u8, out: &mut Vec<(Pat, u8)>| {
        let first = bare;
        let pieces = if promo.is_none() { tail(cs, None, Who::Pieces).map(|p| (p, kind.max(bare_kind))) } else { None };
        if first {
            out.extend(pieces);
        }
        if let Some(p) = tail(cs, promo, Who::Role(Role::Pawn)) {
            let odd = p.file == Some(p.to_file) && p.rank.is_none() && p.capture == Some(false);
            out.push((p, if odd { kind.max(GUESSED) } else { kind }));
        }
        if !first {
            out.extend(pieces);
        }
    };
    if c0 == 'b' {
        pawnish(&cs, EXACT, &mut out);
        if let Some(p) = tail(&cs[1..], promo, Who::Role(Role::Bishop)) {
            out.push((p, FIXED));
        }
    } else if let Some((role, kind)) = role_letter(c0).filter(|_| cs.len() >= 3 && has_square(&cs[1..].iter().collect::<String>())) {
        if let Some(p) = tail(&cs[1..], promo, Who::Role(role)) {
            out.push((p, kind));
        }
        if c0.is_ascii_uppercase() && file_of(c0.to_ascii_lowercase()).is_some() {
            let mut low = cs.clone();
            low[0] = c0.to_ascii_lowercase();
            pawnish(&low, GUESSED, &mut out);
        }
    } else if c0.is_ascii_uppercase() && file_of(c0.to_ascii_lowercase()).is_some() {
        let mut low = cs.clone();
        low[0] = c0.to_ascii_lowercase();
        pawnish(&low, FIXED, &mut out);
    } else {
        pawnish(&cs, EXACT, &mut out);
    }
    let mut loose: Vec<(Pat, u8)> = out
        .iter()
        .filter(|(p, _)| p.capture.is_some() && p.to_rank.is_some())
        .map(|(p, k)| (Pat { capture: None, ..*p }, (*k).max(FIXED)))
        .collect();
    out.append(&mut loose);
    out
}

fn fits(m: Move, p: &Pat, turn: Color, default_queen: bool) -> bool {
    let (from, to, role) = match m {
        Move::Castle { king, rook } => {
            let long = p.file.is_some() && p.rank.is_some() && matches!(p.who, Who::Any | Who::Pieces | Who::Role(Role::King));
            if p.who != Who::Role(Role::King) && !long {
                return false;
            }
            let on_rook = long && p.to_file == rook.file() && p.to_rank == Some(rook.rank());
            (king, if on_rook { rook } else { CastlingSide::from_king_side(king < rook).king_to(turn) }, Role::King)
        }
        Move::Normal { from, to, role, .. } => (from, to, role),
        Move::EnPassant { from, to } => (from, to, Role::Pawn),
        Move::Put { .. } => return false,
    };
    let who = match p.who {
        Who::Role(r) => r == role,
        Who::Pieces => role != Role::Pawn,
        Who::Any => true,
    };
    let promo_ok = if default_queen { p.promo.is_none() && m.promotion() == Some(Role::Queen) } else { m.promotion() == p.promo };
    who && promo_ok
        && to.file() == p.to_file
        && p.to_rank.is_none_or(|r| r == to.rank())
        && p.file.is_none_or(|f| f == from.file())
        && p.rank.is_none_or(|r| r == from.rank())
        && p.capture.is_none_or(|c| c == m.capture().is_some())
}

pub fn candidates(pos: &Chess, raw: &str, bare: bool) -> Vec<(Move, u8)> {
    let legal = pos.legal_moves();
    let mut out: Vec<(Move, u8)> = vec![];
    let push = |out: &mut Vec<(Move, u8)>, m: Move, k: u8| {
        if !out.iter().any(|(x, _)| *x == m) {
            out.push((m, k));
        }
    };
    if let Some(side) = castle_side(raw) {
        for m in legal.iter() {
            if m.castling_side() == Some(side) {
                push(&mut out, *m, EXACT);
            }
        }
        return out;
    }
    let s = clean(raw);
    if s.is_empty() {
        return out;
    }
    let turn = pos.turn();
    let mut list = pats(&s, bare);
    list.sort_by_key(|(_, k)| *k);
    for (p, k) in &list {
        for dq in [false, true] {
            let hits: Vec<Move> = legal.iter().copied().filter(|m| fits(*m, p, turn, dq)).collect();
            let kind = if hits.len() > 1 && p.who != Who::Pieces { (*k).max(GUESSED) } else { *k };
            let kind = if dq { kind.max(FIXED) } else { kind };
            for m in hits {
                push(&mut out, m, kind);
            }
        }
    }
    if out.len() > 1 {
        let hint = check_hint(raw);
        for (m, k) in out.iter_mut() {
            let mut after = pos.clone();
            after.play_unchecked(*m);
            let gives = if !after.is_check() { 0 } else if after.is_checkmate() { 2 } else { 1 };
            if (hint == 2 && gives != 2) || (hint == 1 && gives == 0) {
                *k = (*k).max(FIXED);
            }
        }
    }
    out.sort_by_key(|(_, k)| *k);
    out
}

pub fn check_hint(raw: &str) -> u8 {
    if raw.contains('#') || raw.contains("++") || raw.ends_with("mate") || raw.contains('‡') {
        2
    } else if raw.contains('+') || raw.ends_with("ch") || raw.contains('†') {
        1
    } else {
        0
    }
}

fn piece_like(s: &str) -> bool {
    let cs: Vec<char> = s.chars().collect();
    cs.len() >= 2 && role_letter(cs[0]).is_some() && (cs[1] == 'x' || file_of(cs[1]).is_some() || rank_of(cs[1]).is_some())
}

pub fn wordish(raw: &str) -> bool {
    if castle_side(raw).is_some() {
        return false;
    }
    let s = clean(raw);
    if has_square(&s) {
        return false;
    }
    let letters = s.chars().fold((0usize, 0usize), |(run, best), c| {
        if c.is_ascii_alphabetic() {
            (run + 1, best.max(run + 1))
        } else {
            (0, best)
        }
    });
    !piece_like(&s) || (letters.1 >= 3 && !s.chars().any(|c| c.is_ascii_digit()))
}

fn long_form(c: &str) -> bool {
    let b: Vec<u8> = c.bytes().filter(|x| !matches!(x, b'-' | b'x' | b':')).collect();
    b.len() >= 4 && (b'a'..=b'h').contains(&b[0]) && (b'1'..=b'8').contains(&b[1]) && (b'a'..=b'h').contains(&b[2]) && (b'1'..=b'8').contains(&b[3])
}

fn looks_bare(items: &[Item]) -> bool {
    let (mut pieces, mut squares) = (0, 0);
    for it in items {
        if let Item::Token(t) = it {
            let c = clean(t);
            if !has_square(&c) || long_form(&c) {
                continue;
            }
            let lead = c.chars().next().unwrap_or(' ');
            let lettered = (lead.is_ascii_uppercase() || "kqrn".contains(lead))
                && lead != 'P'
                && role_letter(lead).is_some()
                && has_square(&c[lead.len_utf8()..]);
            if lettered {
                pieces += 1;
            } else {
                squares += 1;
            }
        }
    }
    pieces == 0 && squares >= 6
}

fn skip_number(s: &str) -> &str {
    let s = s.trim_start_matches(['.', '…']);
    let digits = s.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits > 0 && s[digits..].starts_with(['.', '…']) {
        s[digits..].trim_start_matches(['.', '…'])
    } else {
        s
    }
}

struct Glue {
    best: Vec<Move>,
    reached: usize,
    budget: usize,
}

fn glue(pos: &Chess, rest: &str, total: usize, path: &mut Vec<Move>, g: &mut Glue) -> bool {
    let rest = skip_number(rest);
    let done = total - rest.len();
    if done > g.reached {
        g.reached = done;
        g.best = path.clone();
    }
    if rest.is_empty() || is_result(rest) {
        g.reached = total;
        g.best = path.clone();
        return true;
    }
    if g.budget == 0 {
        return false;
    }
    g.budget -= 1;
    let ends: Vec<usize> = rest.char_indices().map(|(i, c)| i + c.len_utf8()).skip(1).take(11).collect();
    for &end in ends.iter().rev() {
        for (m, k) in candidates(pos, &rest[..end], false) {
            if k > FIXED {
                continue;
            }
            let mut next = pos.clone();
            next.play_unchecked(m);
            path.push(m);
            if glue(&next, &rest[end..], total, path, g) {
                return true;
            }
            path.pop();
        }
    }
    false
}

pub fn split_glued(pos: &Chess, tok: &str) -> (Vec<Move>, usize, bool) {
    let mut g = Glue { best: vec![], reached: 0, budget: 20000 };
    let whole = tok.chars().count() > 3 && glue(pos, tok, tok.len(), &mut vec![], &mut g);
    (g.best, g.reached, whole)
}

pub struct Step {
    pub m: Move,
    pub kind: u8,
    pub item: usize,
}

struct Dfs<'a> {
    items: &'a [Item],
    bare: bool,
    level: u8,
    numbers: bool,
    goal_moves: usize,
    goal_numbers: usize,
    budget: usize,
    dead: HashSet<(usize, u64, i64)>,
    path: Vec<Step>,
    best: Vec<(Move, u8, usize)>,
    reach: usize,
    best_offset: Option<i64>,
}

impl<'a> Dfs<'a> {
    fn keep(&mut self, i: usize, offset: Option<i64>) {
        if i > self.reach || self.best.is_empty() && !self.path.is_empty() && i == self.reach {
            self.reach = i;
            self.best = self.path.iter().map(|s| (s.m, s.kind, s.item)).collect();
            self.best_offset = offset;
        }
    }

    fn go(&mut self, i: usize, pos: &Chess, offset: Option<i64>, checked: usize) -> bool {
        self.keep(i, offset);
        let items = self.items;
        if i >= items.len() {
            self.best_offset = offset;
            return self.goal_moves == 0 || self.path.len() >= self.goal_moves;
        }
        if self.goal_moves > 0 && self.path.len() >= self.goal_moves && checked >= self.goal_numbers {
            self.best_offset = offset;
            return true;
        }
        if self.budget == 0 {
            return false;
        }
        self.budget -= 1;
        let key = (i, pos.zobrist_hash::<Zobrist64>(EnPassantMode::Legal).0, offset.unwrap_or(i64::MIN));
        if self.dead.contains(&key) {
            return false;
        }
        let ok = match &items[i] {
            Item::End => self.go(items.len(), pos, offset, checked),
            Item::Number { n, black } => {
                if !self.numbers {
                    self.go(i + 1, pos, offset, checked)
                } else {
                    let fm = pos.fullmoves().get() as i64;
                    let side_ok = (pos.turn() == Color::Black) == *black;
                    match offset {
                        _ if !side_ok => false,
                        None => self.go(i + 1, pos, Some(fm - *n as i64), checked),
                        Some(o) => fm == *n as i64 + o && self.go(i + 1, pos, offset, checked + 1),
                    }
                }
            }
            Item::Token(t) => {
                let mut found = false;
                let cands = candidates(pos, t, self.bare);
                let level = self.level;
                for (m, kind) in cands.iter().copied().filter(|(_, k)| *k <= level) {
                    let mut next = pos.clone();
                    next.play_unchecked(m);
                    self.path.push(Step { m, kind, item: i });
                    if self.go(i + 1, &next, offset, checked) {
                        found = true;
                        break;
                    }
                    self.path.pop();
                }
                if !found && cands.is_empty() && !wordish(t) {
                    let (seq, _, whole) = split_glued(pos, t);
                    if whole && !seq.is_empty() {
                        let mut next = pos.clone();
                        for m in &seq {
                            next.play_unchecked(*m);
                            self.path.push(Step { m: *m, kind: EXACT, item: i });
                        }
                        found = self.go(i + 1, &next, offset, checked);
                        if !found {
                            for _ in &seq {
                                self.path.pop();
                            }
                        }
                    }
                }
                if !found && wordish(t) {
                    found = self.go(i + 1, pos, offset, checked);
                }
                found
            }
        };
        if !ok && self.budget > 0 {
            self.dead.insert(key);
        }
        ok
    }
}

pub struct Outcome {
    pub done: bool,
    pub reach: usize,
    pub steps: Vec<(Move, u8, usize)>,
    pub offset: Option<i64>,
}

#[allow(clippy::too_many_arguments)]
fn search(pos: &Chess, items: &[Item], from: usize, bare: bool, level: u8, numbers: bool, goal: (usize, usize), budget: usize, offset: Option<i64>) -> Outcome {
    let mut d = Dfs {
        items,
        bare,
        level,
        numbers,
        goal_moves: goal.0,
        goal_numbers: goal.1,
        budget,
        dead: HashSet::new(),
        path: vec![],
        best: vec![],
        reach: from,
        best_offset: offset,
    };
    let done = d.go(from, pos, offset, 0);
    if done {
        let steps = d.path.iter().map(|s| (s.m, s.kind, s.item)).collect();
        return Outcome { done, reach: items.len(), steps, offset: d.best_offset };
    }
    Outcome { done, reach: d.reach, steps: d.best, offset: d.best_offset }
}

pub struct Reading {
    pub steps: Vec<(Move, u8, usize)>,
    pub blocked: Option<usize>,
    pub skipped: Vec<usize>,
    pub numbers_ignored: bool,
    pub bare: bool,
}

pub fn read(start: &Chess, items: &[Item]) -> Reading {
    let bare = looks_bare(items);
    let has_numbers = items.iter().any(|x| matches!(x, Item::Number { .. }));
    let mut steps: Vec<(Move, u8, usize)> = vec![];
    let mut skipped = vec![];
    let mut numbers_ignored = false;
    let mut pos = start.clone();
    let mut i = 0;
    let mut repairs = 0;
    let mut offset = None;
    loop {
        let strict = has_numbers && !numbers_ignored;
        let mut best: Option<(Outcome, bool)> = None;
        let width = 1024;
        if bare {
            let out = beam(&pos, items, i, strict, offset, width);
            if out.done || !strict {
                best = Some((out, false));
            } else {
                let loose = beam(&pos, items, i, false, None, width);
                best = Some(if loose.done || loose.reach > out.reach { (loose, true) } else { (out, false) });
            }
        }
        for level in [EXACT, FIXED, GUESSED] {
            if best.as_ref().is_some_and(|(b, _)| b.done) {
                break;
            }
            let out = search(&pos, items, i, bare, level, strict, (0, 0), 60_000, offset);
            if out.done {
                best = Some((out, false));
                break;
            }
            let mut pick = (out, false);
            if strict {
                let loose = search(&pos, items, i, bare, level, false, (0, 0), 60_000, None);
                if loose.done {
                    best = Some((loose, true));
                    break;
                }
                let numbering = matches!(items.get(pick.0.reach), Some(Item::Number { .. }));
                if numbering && loose.reach > pick.0.reach {
                    pick = (loose, true);
                }
            }
            if best.as_ref().is_none_or(|(b, _)| pick.0.reach > b.reach) {
                best = Some(pick);
            }
        }
        let (out, loosened) = best.expect("searched");
        if loosened {
            numbers_ignored = true;
        }
        for s in &out.steps {
            pos.play_unchecked(s.0);
        }
        offset = out.offset;
        steps.extend(out.steps);
        if out.done || out.reach >= items.len() {
            return Reading { steps, blocked: None, skipped, numbers_ignored, bare };
        }
        let b = out.reach;
        let mut resumed = None;
        if repairs < 6 {
            for skip in 1..=3 {
                let j = b + skip;
                if j > items.len() {
                    break;
                }
                let numbered = has_numbers && !numbers_ignored;
                let probe = search(&pos, items, j, bare, GUESSED, numbered, (2, if numbered { 1 } else { 0 }), 4000, offset);
                if probe.done {
                    resumed = Some(j);
                    break;
                }
            }
        }
        match resumed {
            Some(j) => {
                skipped.extend((b..j).filter(|k| matches!(items[*k], Item::Token(_))));
                i = j;
                repairs += 1;
            }
            None => return Reading { steps, blocked: Some(b), skipped, numbers_ignored, bare },
        }
    }
}

fn worth(r: Role) -> i32 {
    match r {
        Role::Pawn => 1,
        Role::Knight | Role::Bishop => 3,
        Role::Rook => 5,
        Role::Queen => 9,
        Role::King => 100,
    }
}

fn hanging(pos: &Chess, side: Color) -> i32 {
    let board = pos.board();
    let occ = board.occupied();
    let mut worst = 0;
    for sq in board.by_color(side) {
        let Some(piece) = board.piece_at(sq) else { continue };
        if piece.role == Role::King {
            continue;
        }
        let attackers = board.attacks_to(sq, !side, occ);
        if attackers.is_empty() {
            continue;
        }
        let lowest = attackers.into_iter().filter_map(|a| board.role_at(a)).map(worth).min().unwrap_or(100);
        let defended = !board.attacks_to(sq, side, occ).is_empty();
        let v = worth(piece.role);
        let loss = if !defended { v } else if lowest < v { v - lowest } else { 0 };
        worst = worst.max(loss);
    }
    worst
}

fn plausibility(before: &Chess, m: Move, after: &Chess, marked: bool, hint: u8, mine: Option<Move>) -> f32 {
    let me = before.turn();
    let again = match (mine, m.from()) {
        (Some(p), Some(f)) if p.to() == f && !p.is_castle() && m.capture().is_none() => 0.2,
        _ => 0.0,
    };
    let unmarked = if marked && hint == 0 && after.is_check() { 1.0 } else { 0.0 };
    let mut c = match m {
        Move::Castle { .. } => 0.0,
        _ => match m.role() {
            Role::Pawn => 0.5,
            Role::Knight => 0.2,
            Role::Bishop => 0.3,
            Role::Rook => 0.4,
            Role::Queen => 0.5,
            Role::King => 0.8,
        },
    };
    let gained = m.capture().map_or(0, worth);
    let risk = hanging(after, me);
    let before_risk = hanging(before, me);
    if risk > gained && risk >= 2 {
        c += if risk > before_risk { 2.0 } else { 1.0 };
    }
    if let (Some(from), Move::Normal { role, to, .. }) = (m.from(), m) {
        let back = me.backrank();
        if matches!(role, Role::Knight | Role::Bishop) && to.rank() == back && from.rank() != back {
            c += 0.6;
        }
        if role == Role::King && before.castles().has_color(me) {
            c += 0.8;
        }
        if before.fullmoves().get() <= 12 && matches!(role, Role::Knight | Role::Bishop) && from.rank() == back {
            c -= 0.3;
        }
        if role == Role::Knight && matches!(to.file(), File::A | File::H) {
            c += 0.3;
        }
        if role == Role::Queen && before.fullmoves().get() <= 8 {
            c += 0.4;
        }
    }
    c + unmarked + again
}

struct Node {
    m: Move,
    kind: u8,
    item: usize,
    prev: Option<Rc<Node>>,
}

#[derive(Clone)]
struct Lane {
    pos: Chess,
    cost: f32,
    last: Option<Rc<Node>>,
    offset: Option<i64>,
}

fn unwind(mut n: Option<Rc<Node>>) -> Vec<(Move, u8, usize)> {
    let mut out = vec![];
    while let Some(x) = n {
        out.push((x.m, x.kind, x.item));
        n = x.prev.clone();
    }
    out.reverse();
    out
}

fn beam(pos: &Chess, items: &[Item], from: usize, numbers: bool, offset: Option<i64>, width: usize) -> Outcome {
    let marked = items.iter().any(|x| matches!(x, Item::Token(t) if check_hint(t) > 0));
    let mut lanes = vec![Lane { pos: pos.clone(), cost: 0.0, last: None, offset }];
    for i in from..items.len() {
        let mut next: Vec<Lane> = vec![];
        match &items[i] {
            Item::End => {
                let best = lanes.into_iter().min_by(|a, b| a.cost.total_cmp(&b.cost)).expect("lane");
                return Outcome { done: true, reach: items.len(), steps: unwind(best.last), offset: best.offset };
            }
            Item::Number { n, black } => {
                for l in lanes.iter() {
                    if !numbers {
                        next.push(l.clone());
                        continue;
                    }
                    let fm = l.pos.fullmoves().get() as i64;
                    if (l.pos.turn() == Color::Black) != *black {
                        continue;
                    }
                    match l.offset {
                        None => next.push(Lane { offset: Some(fm - *n as i64), ..l.clone() }),
                        Some(o) if fm == *n as i64 + o => next.push(l.clone()),
                        _ => {}
                    }
                }
            }
            Item::Token(t) => {
                let word = wordish(t);
                let hint = check_hint(t);
                for l in lanes.iter() {
                    let cands = candidates(&l.pos, t, true);
                    for (m, kind) in cands.iter().copied() {
                        let mut after = l.pos.clone();
                        after.play_unchecked(m);
                        let extra = match kind {
                            EXACT => 0.0,
                            FIXED => 1.5,
                            _ => 3.0,
                        };
                        let mine = l.last.as_ref().and_then(|n| n.prev.as_ref()).map(|n| n.m);
                        let cost = l.cost + extra + plausibility(&l.pos, m, &after, marked, hint, mine);
                        next.push(Lane { pos: after, cost, last: Some(Rc::new(Node { m, kind, item: i, prev: l.last.clone() })), offset: l.offset });
                    }
                    if cands.is_empty() {
                        if word {
                            next.push(l.clone());
                        } else {
                            let (seq, _, whole) = split_glued(&l.pos, t);
                            if whole && !seq.is_empty() {
                                let mut after = l.pos.clone();
                                let mut last = l.last.clone();
                                for m in seq {
                                    after.play_unchecked(m);
                                    last = Some(Rc::new(Node { m, kind: EXACT, item: i, prev: last }));
                                }
                                next.push(Lane { pos: after, cost: l.cost, last, offset: l.offset });
                            }
                        }
                    }
                }
            }
        }
        if next.is_empty() {
            let best = lanes.into_iter().min_by(|a, b| a.cost.total_cmp(&b.cost)).expect("lane");
            return Outcome { done: false, reach: i, steps: unwind(best.last), offset: best.offset };
        }
        let mut seen: HashMap<(u64, i64), usize> = HashMap::new();
        next.sort_by(|a, b| a.cost.total_cmp(&b.cost));
        let mut kept = vec![];
        for l in next {
            let key = (l.pos.zobrist_hash::<Zobrist64>(EnPassantMode::Legal).0, l.offset.unwrap_or(i64::MIN));
            if seen.contains_key(&key) {
                continue;
            }
            seen.insert(key, kept.len());
            kept.push(l);
            if kept.len() >= width {
                break;
            }
        }
        lanes = kept;
    }
    let best = lanes.into_iter().min_by(|a, b| a.cost.total_cmp(&b.cost)).expect("lane");
    Outcome { done: true, reach: items.len(), steps: unwind(best.last), offset: best.offset }
}
