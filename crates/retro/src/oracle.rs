use std::cell::RefCell;
use std::collections::HashMap;

use shakmaty::{san::SanPlus, Chess, Position};
use web_time::Instant;

use crate::beam::BeamParams;
use crate::heur::PINF;
use crate::reach::{self, HeurCache};
use crate::search::{tt_says_dead, Engine, Graph, IdaResult};
use serde::{Deserialize, Serialize};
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

fn tighten(tt: &[u64], pos: &Chess, lb: u32, step: u32) -> u32 {
    let h = Engine::hash(pos);
    let mut b = lb;
    while b < 250 && tt_says_dead(tt, h, b) {
        b += step;
    }
    b
}

fn empty_bound(uci: String, san: String, reaches: bool) -> ChildBound {
    let z = if reaches { Some(0) } else { None };
    ChildBound {
        uci,
        san,
        lower_bound: z,
        reaches_target: reaches,
        work: z,
        white_moves: z,
        black_moves: z,
        white_work: z,
        black_work: z,
    }
}

fn fill_bound(cb: &mut ChildBound, h: &mut crate::heur::Heur, tt: &[u64], pos: &Chess, step: u32) {
    let e = h.eval(pos);
    if e.plies < PINF {
        cb.lower_bound = Some(tighten(tt, pos, e.plies, step));
        cb.work = Some(e.work());
        cb.white_moves = Some(e.w.moves());
        cb.black_moves = Some(e.b.moves());
        cb.white_work = Some(e.w.assign + e.w.cap);
        cb.black_work = Some(e.b.assign + e.b.cap);
    }
}

pub fn position_bounds(fen: &str, target_fen: &str, opts: &MatchOptions) -> Result<ChildBound, String> {
    let pos = parse_start(Some(fen))?;
    with_state(target_fen, opts, |st| {
        let an = reach::analyze_with(&pos, &st.tgt, &mut st.heurs);
        let step = if st.tgt.turn.is_some() { 2 } else { 1 };
        let reaches = st.tgt.matches(&pos);
        let mut cb = empty_bound(String::new(), String::new(), reaches);
        let mut heur = an.heur;
        if !reaches && an.reach.possible {
            if let Some(h) = heur.as_mut() {
                fill_bound(&mut cb, h, &st.tt, &pos, step);
            }
        }
        if let Some(h) = heur {
            put_back(&mut st.heurs, h);
        }
        Ok(cb)
    })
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
            let mut cb = empty_bound(util::uci(m), san, reaches);
            if !reaches {
                if let (true, Some(h)) = (possible, heur.as_mut()) {
                    let fixed = h.tables.fixed;
                    let from = m.from().unwrap();
                    if !(fixed.contains(from) || (m.is_capture() && fixed.contains(m.to()))) {
                        fill_bound(&mut cb, h, &st.tt, &child, step);
                    }
                }
            }
            out.push(cb);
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

pub fn complete_within(
    fen: &str,
    target_fen: &str,
    max_plies: u32,
    opts: &MatchOptions,
    width: usize,
    max_width: usize,
    time_ms: u64,
) -> Result<Feasibility, String> {
    let pos = parse_start(Some(fen))?;
    with_state(target_fen, opts, |st| {
        let an = reach::analyze_with(&pos, &st.tgt, &mut st.heurs);
        let no = |nodes| Feasibility { verdict: Verdict::No, line: vec![], plies: None, nodes };
        let Some(heur) = an.heur else { return Ok(no(0)) };
        if st.tgt.matches(&pos) {
            put_back(&mut st.heurs, heur);
            return Ok(Feasibility { verdict: Verdict::Yes, line: vec![], plies: Some(0), nodes: 0 });
        }
        if !an.reach.possible || an.reach.lower_bound_plies > max_plies {
            put_back(&mut st.heurs, heur);
            return Ok(no(0));
        }
        let req = SolveRequest {
            start_fen: None,
            target_fen: String::new(),
            mode: Mode::Shortest,
            max_solutions: 1,
            time_limit_ms: time_ms.max(1),
            max_plies: Some(max_plies),
            match_opts: opts.clone(),
        };
        let mut noop = |_: &ProgressInfo| true;
        let mut eng = Engine::with_tt(pos, st.tgt.clone(), heur, &req, &mut noop, Instant::now(), 1);
        let taboo = HashMap::new();
        let max_width = max_width.max(width).max(8);
        let mut w = width.max(8);
        loop {
            let p = BeamParams { width: w, max_depth: max_plies, lambda: 0.0, w_h: 1.0, jitter: 0.0, seed: 1, extra_depth: 0 };
            eng.beam(&p, &taboo);
            if !eng.found.is_empty() || eng.aborted() || w >= max_width {
                break;
            }
            w = (w * 2).min(max_width);
        }
        let nodes = eng.nodes;
        let line: Option<Vec<String>> = eng
            .found
            .iter()
            .min_by_key(|f| f.moves.len())
            .map(|f| f.moves.iter().map(|&m| util::uci(m)).collect());
        let Engine { heur, .. } = eng;
        put_back(&mut st.heurs, heur);
        Ok(match line {
            Some(l) => Feasibility { verdict: Verdict::Yes, plies: Some(l.len() as u32), line: l, nodes },
            None => Feasibility { verdict: Verdict::Unknown, line: vec![], plies: None, nodes },
        })
    })
}

#[allow(clippy::too_many_arguments)]
pub fn completion_graph(
    fen: &str,
    target_fen: &str,
    min_plies: u32,
    max_plies: u32,
    opts: &MatchOptions,
    max_positions: usize,
    node_limit: u64,
    time_ms: u64,
) -> Result<GraphReport, String> {
    let pos = parse_start(Some(fen))?;
    with_state(target_fen, opts, |st| {
        let an = reach::analyze_with(&pos, &st.tgt, &mut st.heurs);
        let mut out = GraphReport { complete: true, fens: vec![], edges: vec![], goals: vec![], lengths: vec![], nodes: 0 };
        let Some(heur) = an.heur else { return Ok(out) };
        if !an.reach.possible || st.tgt.matches(&pos) {
            put_back(&mut st.heurs, heur);
            return Ok(out);
        }
        let req = SolveRequest {
            start_fen: None,
            target_fen: String::new(),
            mode: Mode::Shortest,
            max_solutions: 1,
            time_limit_ms: time_ms.max(1),
            max_plies: Some(max_plies),
            match_opts: opts.clone(),
        };
        let mut noop = |_: &ProgressInfo| true;
        let mut eng = Engine::with_tt(pos.clone(), st.tgt.clone(), heur, &req, &mut noop, Instant::now(), 1);
        eng.tt = std::mem::take(&mut st.tt);
        eng.tt_mask = eng.tt.len() - 1;
        eng.node_limit = node_limit.max(1);
        let parity = st.tgt.turn.map(|t| (pos.turn() != t) as u32);
        let lb = an.reach.lower_bound_plies.max(min_plies).max(1);
        let mut g = Graph::default();
        g.node(&pos, Engine::hash(&pos));
        let mut memo = HashMap::new();
        let mut len = lb;
        while len <= max_plies {
            if parity.is_some_and(|p| len % 2 != p) {
                len += 1;
                continue;
            }
            match eng.graph_dfs(&pos, len, &mut memo, &mut g, max_positions) {
                Some(true) => out.lengths.push(len),
                Some(false) => {}
                None => {
                    out.complete = false;
                    break;
                }
            }
            len += 1;
        }
        out.nodes = eng.nodes;
        let Engine { tt, heur, .. } = eng;
        st.tt = tt;
        put_back(&mut st.heurs, heur);
        out.fens = g.fens;
        out.edges = g.edges.into_iter().map(|(a, b, m)| (a as u32, b as u32, util::uci(m))).collect();
        out.goals = g.goals.into_iter().map(|i| i as u32).collect();
        Ok(out)
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GraphReport {
    pub complete: bool,
    pub fens: Vec<String>,
    pub edges: Vec<(u32, u32, String)>,
    pub goals: Vec<u32>,
    pub lengths: Vec<u32>,
    pub nodes: u64,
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
