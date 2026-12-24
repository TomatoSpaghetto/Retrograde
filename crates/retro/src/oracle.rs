//! Fast feasibility oracle for engine-guided search in the UI: per-move lower bounds,
//! bounded "can it still be reached?" checks and plain lower bounds.
//!
//! A per-thread cache keyed by (target FEN, match options) keeps the parsed target, the heuristic
//! tables (keyed by permanent-obstacle set) and a shared dead-end table across calls. Dead-end
//! entries are facts about (position, plies left) for this target, so they stay valid whatever
//! start position the next call uses, and bounds get tighter the more the oracle is used.

use std::cell::RefCell;

use shakmaty::{san::SanPlus, Chess, Position};
use web_time::Instant;

use crate::heur::PINF;
use crate::reach::{self, HeurCache};
use crate::search::{tt_says_dead, Engine, IdaResult};
use crate::spec::{parse_start, Target};
use crate::{util, ChildBound, Feasibility, MatchOptions, Mode, ProgressInfo, SolveRequest, Verdict};

const TT_BITS: u32 = 21;
const MAX_HEURS: usize = 6;

struct State {
    key: String,
    tgt: Target,
    heurs: HeurCache,
    tt: Vec<u64>,
}

thread_local! {
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
}

fn with_state<R>(
    target_fen: &str,
    opts: &MatchOptions,
    f: impl FnOnce(&mut State) -> Result<R, String>,
) -> Result<R, String> {
    let key = format!("{}|{:?}", target_fen.trim(), opts);
    STATE.with(|cell| {
        let mut st = cell.borrow_mut();
        if st.as_ref().map_or(true, |s| s.key != key) {
            let tgt = Target::parse(target_fen, opts)?;
            // Reuse the dead-end table's memory, but clear it: its facts belong to the old target.
            let tt = match st.take() {
                Some(mut old) => {
                    old.tt.iter_mut().for_each(|x| *x = 0);
                    old.tt
                }
                None => vec![0; 1 << TT_BITS],
            };
            *st = Some(State { key, tgt, heurs: Vec::new(), tt });
        }
        f(st.as_mut().unwrap())
    })
}

fn put_back(heurs: &mut HeurCache, heur: crate::heur::Heur) {
    let fixed = heur.tables.fixed;
    heurs.insert(0, (fixed, heur));
    heurs.truncate(MAX_HEURS);
}

/// Raises an admissible bound using proven dead ends (no path of exactly that length).
fn tighten(tt: &[u64], pos: &Chess, lb: u32, step: u32) -> u32 {
    let h = Engine::hash(pos);
    let mut b = lb;
    while b < 250 && tt_says_dead(tt, h, b) {
        b += step;
    }
    b
}

pub fn children_bounds(fen: &str, target_fen: &str, opts: &MatchOptions) -> Result<Vec<ChildBound>, String> {
    let pos = parse_start(Some(fen))?;
    with_state(target_fen, opts, |st| {
        let an = reach::analyze_with(&pos, &st.tgt, &mut st.heurs);
        let possible = an.reach.possible;
        let mut heur = an.heur;
        let step = if st.tgt.turn.is_some() { 2 } else { 1 };
        let mut out = Vec::new();
        for m in pos.legal_moves() {
            let san = SanPlus::from_move(pos.clone(), m).to_string();
            let mut child = pos.clone();
            child.play_unchecked(m);
            let reaches = st.tgt.matches(&child);
            let lower_bound = if reaches {
                Some(0)
            } else if !possible {
                None
            } else if let Some(h) = heur.as_mut() {
                let fixed = h.tables.fixed;
                let from = m.from().unwrap();
                if fixed.contains(from) || (m.is_capture() && fixed.contains(m.to())) {
                    None
                } else {
                    let p = h.lb(&child);
                    if p >= PINF {
                        None
                    } else {
                        Some(tighten(&st.tt, &child, p, step))
                    }
                }
            } else {
                None
            };
            out.push(ChildBound { uci: util::uci(m), san, lower_bound, reaches_target: reaches });
        }
        if let Some(h) = heur {
            put_back(&mut st.heurs, h);
        }
        Ok(out)
    })
}

pub fn feasible_within(
    fen: &str,
    target_fen: &str,
    max_plies: u32,
    opts: &MatchOptions,
    node_limit: u64,
) -> Result<Feasibility, String> {
    let pos = parse_start(Some(fen))?;
    with_state(target_fen, opts, |st| {
        let an = reach::analyze_with(&pos, &st.tgt, &mut st.heurs);
        let no = |nodes| Feasibility { verdict: Verdict::No, line: vec![], plies: None, nodes };
        let Some(heur) = an.heur else { return Ok(no(0)) };
        if !an.reach.possible || an.reach.lower_bound_plies > max_plies {
            put_back(&mut st.heurs, heur);
            return Ok(no(0));
        }
        let req = SolveRequest {
            start_fen: None,
            target_fen: String::new(),
            mode: Mode::Shortest,
            max_solutions: 1,
            time_limit_ms: 3_600_000,
            max_plies: Some(max_plies),
            match_opts: opts.clone(),
        };
        let mut noop = |_: &ProgressInfo| true;
        let mut eng = Engine::with_tt(pos, st.tgt.clone(), heur, &req, &mut noop, Instant::now(), 1);
        eng.tt = std::mem::take(&mut st.tt);
        eng.tt_mask = eng.tt.len() - 1;
        eng.node_limit = node_limit.max(1);
        let res = eng.ida();
        let nodes = eng.nodes;
        let line: Vec<String> = eng.first.take().unwrap_or_default().into_iter().map(util::uci).collect();
        let Engine { tt, heur, .. } = eng;
        st.tt = tt;
        put_back(&mut st.heurs, heur);
        Ok(match res {
            IdaResult::Found(b) => Feasibility { verdict: Verdict::Yes, line, plies: Some(b), nodes },
            IdaResult::Exhausted(_) => no(nodes),
            IdaResult::Aborted(_) => Feasibility { verdict: Verdict::Unknown, line: vec![], plies: None, nodes },
        })
    })
}

pub fn lower_bound(start_fen: Option<&str>, target_fen: &str, opts: &MatchOptions) -> Result<Option<u32>, String> {
    let pos = parse_start(start_fen)?;
    with_state(target_fen, opts, |st| {
        let an = reach::analyze_with(&pos, &st.tgt, &mut st.heurs);
        let possible = an.reach.possible;
        let lb = an.reach.lower_bound_plies;
        if let Some(h) = an.heur {
            put_back(&mut st.heurs, h);
        }
        if !possible {
            return Ok(None);
        }
        let step = if st.tgt.turn.is_some() { 2 } else { 1 };
        Ok(Some(tighten(&st.tt, &pos, lb, step)))
    })
}
