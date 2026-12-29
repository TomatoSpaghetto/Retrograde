use std::collections::HashMap;
use std::rc::Rc;

use shakmaty::{zobrist::Zobrist64, Chess, EnPassantMode, Move, Position};
use web_time::{Duration, Instant};

use crate::heur::{splitmix, Heur, PINF};
use crate::plaus::{self, PlyCtx};
use crate::reach;
use crate::spec::{parse_start, Target};
use crate::util::{self, move_key, plan_key};
use crate::{Mode, ProgressInfo, Reachability, Solution, SolveReport, SolveRequest, Status};

#[cfg(not(target_arch = "wasm32"))]
fn debug_enabled() -> bool {
    std::env::var("RETRO_DEBUG").is_ok()
}
#[cfg(target_arch = "wasm32")]
fn debug_enabled() -> bool {
    false
}

pub(crate) struct Found {
    pub moves: Vec<Move>,
    pub bad: f32,
    pub method: &'static str,
}

pub(crate) struct Engine<'p> {
    pub start: Chess,
    pub tgt: Target,
    pub heur: Heur,
    pub(crate) tt: Vec<u64>,
    pub(crate) tt_mask: usize,
    rsalt: [u64; 256],
    pub nodes: u64,
    pub t0: Instant,
    pub deadline: Instant,
    pub hard_deadline: Instant,
    last_report: Instant,
    progress: &'p mut dyn FnMut(&ProgressInfo) -> bool,
    pub cancelled: bool,
    pub timed_out: bool,
    pub phase: &'static str,
    pub bound: u32,
    pub found: Vec<Found>,
    plan_index: HashMap<u64, usize>,
    pending: Vec<Solution>,
    pub max_solutions: usize,
    pub start_ply: u32,
    pub max_plies: u32,
    pub(crate) first: Option<Vec<Move>>,
    collect_all: bool,
    rand: u64,
    pub base: u32,
    pub evals: u64,
    used: std::collections::HashSet<u64>,
    pub node_limit: u64,
}

#[derive(Default)]
pub(crate) struct Graph {
    pub index: HashMap<u64, usize>,
    pub fens: Vec<String>,
    pub edges: Vec<(usize, usize, Move)>,
    pub goals: Vec<usize>,
    edge_set: std::collections::HashSet<(usize, usize)>,
}

impl Graph {
    pub fn node(&mut self, pos: &Chess, h: u64) -> usize {
        if let Some(&i) = self.index.get(&h) {
            return i;
        }
        let i = self.fens.len();
        self.fens.push(util::fen(pos));
        self.index.insert(h, i);
        i
    }
    pub fn edge(&mut self, from: usize, to: usize, m: Move) {
        if self.edge_set.insert((from, to)) {
            self.edges.push((from, to, m));
        }
    }
    pub fn goal(&mut self, i: usize) {
        if !self.goals.contains(&i) {
            self.goals.push(i);
        }
    }
}

const TT_BITS: u32 = 21;
const REPORT_EVERY: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Copy)]
pub(crate) enum IdaResult {
    Found(u32),
    Exhausted(u32),
    Aborted(u32),
}

impl<'p> Engine<'p> {
    pub fn new(
        start: Chess,
        tgt: Target,
        heur: Heur,
        req: &SolveRequest,
        progress: &'p mut dyn FnMut(&ProgressInfo) -> bool,
        t0: Instant,
    ) -> Engine<'p> {
        Self::with_tt(start, tgt, heur, req, progress, t0, TT_BITS)
    }

    pub fn with_tt(
        start: Chess,
        tgt: Target,
        heur: Heur,
        req: &SolveRequest,
        progress: &'p mut dyn FnMut(&ProgressInfo) -> bool,
        t0: Instant,
        tt_bits: u32,
    ) -> Engine<'p> {
        let mut rsalt = [0u64; 256];
        for (i, s) in rsalt.iter_mut().enumerate() {
            *s = splitmix(0xABCD_0000 + i as u64);
        }
        let start_ply = util::game_ply(&start);
        Engine {
            start,
            tgt,
            heur,
            tt: vec![0; 1 << tt_bits],
            tt_mask: (1 << tt_bits) - 1,
            rsalt,
            nodes: 0,
            t0,
            deadline: t0 + Duration::from_millis(req.time_limit_ms),
            hard_deadline: t0 + Duration::from_millis(req.time_limit_ms),
            last_report: t0,
            progress,
            cancelled: false,
            timed_out: false,
            phase: "start",
            bound: 0,
            found: Vec::new(),
            plan_index: HashMap::new(),
            pending: Vec::new(),
            max_solutions: req.max_solutions.max(1),
            start_ply,
            max_plies: req.max_plies.unwrap_or(200).min(250),
            first: None,
            collect_all: false,
            rand: 0,
            base: 0,
            evals: 0,
            used: Default::default(),
            node_limit: u64::MAX,
        }
    }

    #[inline]
    pub fn hash(pos: &Chess) -> u64 {
        pos.zobrist_hash::<Zobrist64>(EnPassantMode::Legal).0
    }

    pub fn elapsed_ms(&self) -> u64 {
        self.t0.elapsed().as_millis() as u64
    }

    pub fn report(&mut self, force: bool) {
        let now = Instant::now();
        if !force && now.duration_since(self.last_report) < REPORT_EVERY {
            return;
        }
        self.last_report = now;
        let info = ProgressInfo {
            phase: self.phase.to_string(),
            nodes: self.nodes,
            elapsed_ms: self.elapsed_ms(),
            current_bound: self.bound,
            solutions_found: self.found.len(),
            new_solutions: std::mem::take(&mut self.pending),
        };
        if !(self.progress)(&info) {
            self.cancelled = true;
        }
    }

    #[inline]
    pub fn tick(&mut self) -> bool {
        self.nodes += 1;
        if self.nodes & 255 == 0 {
            let now = Instant::now();
            if now >= self.deadline || now >= self.hard_deadline || self.nodes >= self.node_limit {
                self.timed_out = true;
            }
            if now.duration_since(self.last_report) >= REPORT_EVERY {
                self.report(false);
            }
        }
        self.cancelled || self.timed_out
    }

    #[inline]
    pub fn aborted(&self) -> bool {
        self.cancelled || self.timed_out
    }

    pub fn set_phase_deadline(&mut self, ms_from_now: u64) {
        self.timed_out = false;
        let d = Instant::now() + Duration::from_millis(ms_from_now);
        self.deadline = if d < self.hard_deadline { d } else { self.hard_deadline };
    }

    pub fn time_left_ms(&self) -> u64 {
        self.hard_deadline.saturating_duration_since(Instant::now()).as_millis() as u64
    }

    pub fn add_solution(&mut self, moves: &[Move], method: &'static str) -> bool {
        let Some(end) = util::verify(&self.start, moves, &self.tgt) else {
            return false;
        };
        let plan = plan_key(&self.start, moves);
        let bad = plaus::game_badness(&self.start, moves, self.start_ply);
        if let Some(&i) = self.plan_index.get(&plan) {
            let f = &mut self.found[i];
            if f.moves.len() == moves.len() && bad + 0.01 < f.bad {
                f.moves = moves.to_vec();
                f.bad = bad;
            }
            return false;
        }
        self.plan_index.insert(plan, self.found.len());
        let mut turn = self.start.turn();
        for &m in moves {
            self.used.insert(move_key(turn, m));
            turn = !turn;
        }
        self.found.push(Found { moves: moves.to_vec(), bad, method });
        let sol = self.make_solution(self.found.len() - 1, &end);
        self.pending.push(sol);
        self.report(true);
        true
    }

    pub fn score(&self, i: usize) -> f32 {
        let f = &self.found[i];
        plaus::score_from_badness(f.bad, f.moves.len() as u32, self.base)
    }

    fn make_solution(&self, i: usize, end: &Chess) -> Solution {
        let f = &self.found[i];
        let score = self.score(i);
        Solution {
            uci: f.moves.iter().map(|&m| util::uci(m)).collect(),
            san: util::san_line(&self.start, &f.moves),
            plies: f.moves.len() as u32,
            plan_id: i as u32,
            score: (score * 10.0).round() / 10.0,
            final_fen: util::fen(end),
        }
    }

    #[inline]
    pub fn moves(&self, pos: &Chess) -> shakmaty::MoveList {
        let fixed = self.heur.tables.fixed;
        let mut ml = pos.legal_moves();
        if fixed.any() {
            ml.retain(|m| {
                let from = m.from().unwrap();
                !fixed.contains(from) && !(m.is_capture() && fixed.contains(m.to()))
            });
        }
        ml
    }

    fn children(&mut self, pos: &Chess, r: u32) -> Vec<(u32, Move, Chess)> {
        let ml = self.moves(pos);
        let mut kids = Vec::with_capacity(ml.len());
        self.evals += ml.len() as u64;
        for m in ml {
            let mut c = pos.clone();
            c.play_unchecked(m);
            let ev = self.heur.eval(&c);
            if ev.plies <= r - 1 {
                let mut key = (ev.plies << 20) | (ev.work().min(1000) << 10);
                if self.rand != 0 {
                    self.rand ^= self.rand << 13;
                    self.rand ^= self.rand >> 7;
                    self.rand ^= self.rand << 17;
                    key += (self.rand % 1024) as u32;
                }
                kids.push((key, m, c));
            }
        }
        kids.sort_unstable_by_key(|k| k.0);
        kids
    }

    #[inline]
    fn tt_key(&self, h: u64, r: u32) -> u64 {
        (h ^ self.rsalt[(r & 255) as usize]) | 1
    }

    fn dfs(&mut self, pos: &Chess, r: u32, path: &mut Vec<Move>) -> bool {
        if self.tick() {
            return false;
        }
        if r == 0 {
            if self.tgt.matches(pos) {
                if self.collect_all {
                    let p = path.clone();
                    self.add_solution(&p, "exact");
                    return true;
                }
                self.first = Some(path.clone());
                return true;
            }
            return false;
        }
        let key = self.tt_key(Self::hash(pos), r);
        let slot = (key.rotate_left(21) as usize) & self.tt_mask;
        if self.tt[slot] == key {
            return false;
        }
        let kids = self.children(pos, r);
        let mut found = false;
        for (_, m, c) in kids {
            path.push(m);
            let f = self.dfs(&c, r - 1, path);
            path.pop();
            if f {
                found = true;
                if !self.collect_all || self.found.len() >= self.max_solutions {
                    return true;
                }
            }
            if self.aborted() {
                return found;
            }
        }
        if !found && !self.aborted() {
            self.tt[slot] = key;
        }
        found
    }

    pub(crate) fn ida(&mut self) -> IdaResult {
        let h0 = self.heur.lb(&self.start);
        if h0 >= PINF {
            return IdaResult::Exhausted(0);
        }
        let step = if self.tgt.turn.is_some() { 2 } else { 1 };
        let mut bound = h0;
        loop {
            if bound > self.max_plies {
                return IdaResult::Exhausted(bound);
            }
            self.bound = bound;
            self.report(true);
            let mut path = Vec::new();
            let start = self.start.clone();
            if self.dfs(&start, bound, &mut path) {
                return IdaResult::Found(bound);
            }
            if self.aborted() {
                return IdaResult::Aborted(bound);
            }
            bound += step;
        }
    }

    pub(crate) fn graph_dfs(&mut self, pos: &Chess, r: u32, memo: &mut HashMap<u64, bool>, g: &mut Graph, cap: usize) -> Option<bool> {
        if self.tick() {
            return None;
        }
        let here = self.tgt.matches(pos);
        if r == 0 {
            return Some(here);
        }
        if here {
            return Some(false);
        }
        let h = Self::hash(pos);
        let key = self.tt_key(h, r);
        let slot = (key.rotate_left(21) as usize) & self.tt_mask;
        if self.tt[slot] == key {
            return Some(false);
        }
        if let Some(&v) = memo.get(&key) {
            return Some(v);
        }
        let mut live: Vec<(Move, Chess)> = Vec::new();
        let mut stopped = false;
        for (_, m, c) in self.children(pos, r) {
            match self.graph_dfs(&c, r - 1, memo, g, cap) {
                Some(true) => live.push((m, c)),
                Some(false) => {}
                None => {
                    stopped = true;
                    break;
                }
            }
        }
        let alive = !live.is_empty();
        if alive {
            let from = g.node(pos, h);
            for (m, c) in live {
                let to = g.node(&c, Self::hash(&c));
                if r == 1 {
                    g.goal(to);
                }
                g.edge(from, to, m);
            }
        }
        if stopped {
            return None;
        }
        if alive {
            memo.insert(key, true);
            if g.fens.len() > cap {
                self.timed_out = true;
                return None;
            }
        } else {
            self.tt[slot] = key;
        }
        Some(alive)
    }

    fn count(&mut self, pos: &Chess, r: u32, memo: &mut HashMap<u64, u64>, cap: usize) -> Option<u64> {
        if self.tick() {
            return None;
        }
        if r == 0 {
            return Some(self.tgt.matches(pos) as u64);
        }
        let key = self.tt_key(Self::hash(pos), r);
        let slot = (key.rotate_left(21) as usize) & self.tt_mask;
        if self.tt[slot] == key {
            return Some(0);
        }
        if let Some(&v) = memo.get(&key) {
            return Some(v);
        }
        let mut total = 0u64;
        for (_, _, c) in self.children(pos, r) {
            total = total.saturating_add(self.count(&c, r - 1, memo, cap)?);
        }
        if total == 0 {
            self.tt[slot] = key;
            return Some(0);
        }
        if memo.len() >= cap {
            return None;
        }
        memo.insert(key, total);
        Some(total)
    }

    fn plans(
        &mut self,
        pos: &Chess,
        r: u32,
        memo: &mut HashMap<u64, Rc<Vec<u64>>>,
        empty: &Rc<Vec<u64>>,
        budget: &mut usize,
    ) -> Option<Rc<Vec<u64>>> {
        if self.tick() {
            return None;
        }
        if r == 0 {
            return Some(if self.tgt.matches(pos) { Rc::new(vec![0]) } else { empty.clone() });
        }
        let key = self.tt_key(Self::hash(pos), r);
        let slot = (key.rotate_left(21) as usize) & self.tt_mask;
        if self.tt[slot] == key {
            return Some(empty.clone());
        }
        if let Some(v) = memo.get(&key) {
            return Some(v.clone());
        }
        let turn = pos.turn();
        let mut out: Vec<u64> = Vec::new();
        for (_, m, c) in self.children(pos, r) {
            let sub = self.plans(&c, r - 1, memo, empty, budget)?;
            if !sub.is_empty() {
                let mk = move_key(turn, m);
                out.extend(sub.iter().map(|&h| h.wrapping_add(mk)));
            }
        }
        out.sort_unstable();
        out.dedup();
        if out.is_empty() {
            self.tt[slot] = key;
            return Some(empty.clone());
        }
        if out.len() > 50_000 || out.len() > *budget {
            return None;
        }
        *budget -= out.len();
        let rc = if out.is_empty() { empty.clone() } else { Rc::new(out) };
        memo.insert(key, rc.clone());
        Some(rc)
    }

    fn reconstruct(&mut self, plan: u64, r0: u32, memo: &HashMap<u64, Rc<Vec<u64>>>) -> Option<Vec<Move>> {
        let mut pos = self.start.clone();
        let mut ctx = PlyCtx { ply: self.start_ply, ..Default::default() };
        let mut left = plan;
        let mut out = Vec::new();
        for r in (1..=r0).rev() {
            let turn = pos.turn();
            let mut best: Option<(f32, Move, Chess, u64)> = None;
            for (_, m, c) in self.children(&pos, r) {
                let rest = left.wrapping_sub(move_key(turn, m));
                let ok = if r == 1 {
                    rest == 0 && self.tgt.matches(&c)
                } else {
                    let k = self.tt_key(Self::hash(&c), r - 1);
                    memo.get(&k).map_or(false, |s| s.binary_search(&rest).is_ok())
                };
                if ok {
                    let b = plaus::badness(&pos, m, &c, &ctx);
                    if best.as_ref().map_or(true, |x| b < x.0) {
                        best = Some((b, m, c, rest));
                    }
                }
            }
            let (_, m, c, rest) = best?;
            ctx = ctx.after(&pos, m);
            out.push(m);
            pos = c;
            left = rest;
        }
        Some(out)
    }

    fn enumerate_shortest(&mut self, b: u32, budget_ms: u64, do_count: bool) -> (Option<u64>, Option<u64>) {
        let end = Instant::now() + Duration::from_millis(budget_ms);
        let left = |e: &Instant| e.saturating_duration_since(Instant::now()).as_millis() as u64;
        let start = self.start.clone();
        if self.found.len() < self.max_solutions {
            self.phase = "collecting";
            self.set_phase_deadline((left(&end) / 4).max(30));
            self.window_variants(b as u32, self.max_solutions);
        }
        let mut count = None;
        if do_count {
            self.phase = "counting";
            self.set_phase_deadline((left(&end) / 2).max(50));
            let mut memo = HashMap::new();
            count = self.count(&start, b, &mut memo, 2_000_000);
        }
        self.phase = "plans";
        self.set_phase_deadline((left(&end) * 2 / 3).max(50));
        let mut plan_count = None;
        if count.is_some() || !do_count {
            let empty = Rc::new(Vec::new());
            let mut memo = HashMap::new();
            let mut budget = 4_000_000usize;
            if let Some(root) = self.plans(&start, b, &mut memo, &empty, &mut budget) {
                plan_count = Some(root.len() as u64);
                self.phase = "collecting";
                self.set_phase_deadline(left(&end).max(50));
                let want = (self.max_solutions * 4).min(root.len()).max(1);
                let stride = (root.len() / want).max(1);
                let mut picked = 0;
                let mut i = 0;
                while i < root.len() && picked < want && !self.aborted() {
                    if let Some(moves) = self.reconstruct(root[i], b, &memo) {
                        self.add_solution(&moves, "exact");
                        picked += 1;
                    }
                    i += stride;
                }
                return (count, plan_count);
            }
        }
        self.phase = "collecting";
        self.set_phase_deadline((left(&end) * 7 / 10).max(50));
        self.window_variants(b, self.max_solutions * 3);
        self.set_phase_deadline(left(&end).max(50));
        let mut stale = 0;
        let mut seed = 1u64;
        while !self.aborted() && self.found.len() < self.max_solutions && stale < 25 {
            self.rand = splitmix(seed) | 1;
            seed += 1;
            self.first = None;
        let mut path = Vec::new();
            if !self.dfs(&start, b, &mut path) {
                break;
            }
            if let Some(f) = self.first.take() {
                if self.add_solution(&f, "exact") {
                    stale = 0;
                } else {
                    stale += 1;
                }
            }
            if debug_enabled() {
                eprintln!("  restart {seed}: {} ms, plans {}", self.elapsed_ms(), self.found.len());
            }
        }
        self.rand = 0;
        (count, plan_count)
    }

    fn enumerate_shortest_plans_only(&mut self, b: u32) {
        let start = self.start.clone();
        let empty = Rc::new(Vec::new());
        let mut memo = HashMap::new();
        let mut budget = 500_000usize;
        if let Some(root) = self.plans(&start, b, &mut memo, &empty, &mut budget) {
            let want = self.max_solutions.min(root.len());
            let stride = (root.len() / want.max(1)).max(1);
            let mut i = 0;
            let mut picked = 0;
            while i < root.len() && picked < want && !self.aborted() {
                if let Some(moves) = self.reconstruct(root[i], b, &memo) {
                    self.add_solution(&moves, "exact");
                    picked += 1;
                }
                i += stride;
            }
        }
    }

    fn window_variants(&mut self, b: u32, want: usize) {
        let b = b as usize;
        if b < 4 {
            return;
        }
        let mut done: std::collections::HashSet<(u64, u64)> = Default::default();
        for win in [6usize, 8, 10, 12, 14] {
            if win > b {
                break;
            }
            let mut gi = 0;
            while gi < self.found.len() && self.found.len() < want && !self.aborted() {
                let game = self.found[gi].moves.clone();
                gi += 1;
                if game.len() != b {
                    continue;
                }
                let mut positions = Vec::with_capacity(b + 1);
                let mut p = self.start.clone();
                positions.push(p.clone());
                for &m in &game {
                    p.play_unchecked(m);
                    positions.push(p.clone());
                }
                let mut i = b - win;
                loop {
                    if self.aborted() || self.found.len() >= want {
                        break;
                    }
                    let (pi, pj) = (&positions[i], &positions[i + win]);
                    if done.insert((Self::hash(pi), Self::hash(pj))) {
                        let budget = (self.time_left_ms() / 6).clamp(20, 400);
                        for seg in sub_solve(pi, pj, win as u32, budget, self.max_solutions * 2) {
                            let mut full = game[..i].to_vec();
                            full.extend_from_slice(&seg);
                            full.extend_from_slice(&game[i + win..]);
                            self.add_solution(&full, "exact");
                        }
                        self.tick();
                    }
                    if i < win / 2 {
                        break;
                    }
                    i -= win / 2;
                }
            }
            if self.found.len() >= want {
                break;
            }
        }
    }

    pub fn finish(mut self, reach: Reachability, extra: ReportExtra) -> SolveReport {
        if let Some(s) = self.found.iter().map(|f| f.moves.len() as u32).min() {
            self.base = if extra.proven { extra.lower_bound } else { s.min(extra.lower_bound.max(s)) };
        }
        let scores: Vec<f32> = (0..self.found.len()).map(|i| self.score(i)).collect();
        let mut order: Vec<usize> = (0..self.found.len()).collect();
        match extra.mode {
            Mode::Shortest => order.sort_by(|&a, &b| {
                let (fa, fb) = (&self.found[a], &self.found[b]);
                fa.moves.len().cmp(&fb.moves.len()).then(scores[b].partial_cmp(&scores[a]).unwrap())
            }),
            Mode::Realistic => order.sort_by(|&a, &b| {
                let (fa, fb) = (&self.found[a], &self.found[b]);
                scores[b].partial_cmp(&scores[a]).unwrap().then(fa.moves.len().cmp(&fb.moves.len()))
            }),
        }
        order.truncate(self.max_solutions);
        let mut methods: Vec<&str> = order.iter().map(|&i| self.found[i].method).collect();
        methods.sort();
        methods.dedup();
        let solutions: Vec<Solution> = order
            .iter()
            .filter_map(|&i| {
                let end = util::verify(&self.start, &self.found[i].moves, &self.tgt)?;
                Some(self.make_solution(i, &end))
            })
            .collect();
        if !self.pending.is_empty() {
            self.report(true);
        }
        if debug_enabled() {
            eprintln!("  evals {} nodes {} cache misses {}", self.evals, self.nodes, self.heur.misses);
        }
        let shortest = self.found.iter().map(|f| f.moves.len() as u32).min();
        let status = if !solutions.is_empty() {
            Status::Solved
        } else if extra.exhausted {
            Status::Impossible
        } else {
            Status::NotFound
        };
        let message = extra.message(shortest, solutions.len(), self.cancelled);
        SolveReport {
            status,
            reachability: reach,
            solutions,
            shortest_plies: shortest,
            proven_shortest: extra.proven && shortest.is_some(),
            shortest_game_count: extra.count,
            plan_count: extra.plans,
            nodes: self.nodes,
            elapsed_ms: self.elapsed_ms(),
            message,
            proven_lower_bound: extra.lower_bound,
            method: methods.join("+"),
        }
    }
}

pub(crate) fn tt_says_dead(tt: &[u64], h: u64, r: u32) -> bool {
    let key = (h ^ splitmix(0xABCD_0000 + (r & 255) as u64)) | 1;
    let slot = (key.rotate_left(21) as usize) & (tt.len() - 1);
    tt[slot] == key
}

fn sub_solve(a: &Chess, b: &Chess, len: u32, budget_ms: u64, max: usize) -> Vec<Vec<Move>> {
    let Ok(tgt) = Target::parse(&util::fen(b), &crate::MatchOptions::default()) else { return vec![] };
    let an = reach::analyze(a, &tgt);
    if !an.reach.possible {
        return vec![];
    }
    let heur = an.heur;
    let Some(heur) = heur else { return vec![] };
    let req = SolveRequest {
        start_fen: None,
        target_fen: String::new(),
        mode: Mode::Shortest,
        max_solutions: max,
        time_limit_ms: budget_ms,
        max_plies: Some(len),
        match_opts: Default::default(),
    };
    let mut noop = |_: &ProgressInfo| true;
    let mut eng = Engine::with_tt(a.clone(), tgt, heur, &req, &mut noop, Instant::now(), 16);
    eng.base = len;
    eng.enumerate_shortest_plans_only(len);
    eng.found.into_iter().map(|f| f.moves).collect()
}

pub(crate) fn sub_shortest(a: &Chess, b: &Chess, max_len: u32, budget_ms: u64) -> Option<Vec<Move>> {
    let tgt = Target::parse(&util::fen(b), &crate::MatchOptions::default()).ok()?;
    let an = reach::analyze(a, &tgt);
    if !an.reach.possible {
        return None;
    }
    let heur = an.heur?;
    if an.reach.lower_bound_plies > max_len {
        return None;
    }
    let req = SolveRequest {
        start_fen: None,
        target_fen: String::new(),
        mode: Mode::Shortest,
        max_solutions: 1,
        time_limit_ms: budget_ms,
        max_plies: Some(max_len),
        match_opts: Default::default(),
    };
    let mut noop = |_: &ProgressInfo| true;
    let mut eng = Engine::with_tt(a.clone(), tgt, heur, &req, &mut noop, Instant::now(), 16);
    match eng.ida() {
        IdaResult::Found(_) => eng.first.take(),
        _ => None,
    }
}

pub(crate) struct ReportExtra {
    pub mode: Mode,
    pub proven: bool,
    pub exhausted: bool,
    pub count: Option<u64>,
    pub plans: Option<u64>,
    pub lower_bound: u32,
    pub max_plies: u32,
}

fn plies_text(p: u32) -> String {
    let moves = (p + 1) / 2;
    format!("{p} plies (~{moves} moves each side)").replace("(~", "(about ")
}

impl ReportExtra {
    fn message(&self, shortest: Option<u32>, n: usize, cancelled: bool) -> String {
        let stop = if cancelled { " (stopped early)" } else { "" };
        match (shortest, self.mode) {
            (None, _) if self.exhausted => {
                format!("No game of at most {} plies reaches the target{stop}.", self.max_plies)
            }
            (None, _) => format!(
                "No game found in the time available{stop}. The search proved that any game needs at least {} plies.",
                self.lower_bound
            ),
            (Some(s), Mode::Shortest) if self.proven => {
                let mut m = format!("Shortest possible: {}. ", plies_text(s));
                let games = |c: u64| if c == 1 { "is exactly 1 game".to_string() } else { format!("are exactly {c} games") };
                match (self.count, self.plans) {
                    (Some(1), _) => m += "There is exactly 1 game of that length.",
                    (Some(c), Some(1)) => m += &format!(
                        "There {} of that length, all the same plan (one set of moves, played in different orders).", games(c)
                    ),
                    (Some(c), Some(p)) => m += &format!(
                        "There {} of that length, made of {p} different plans (sets of moves played in different orders).", games(c)
                    ),
                    (Some(c), None) => m += &format!("There {} of that length.", games(c)),
                    _ => m += "Too many games of that length to count in the time available.",
                }
                m + stop
            }
            (Some(s), Mode::Shortest) => format!(
                "Found {}; the shortest is {} plies. Any game needs at least {} plies, but proving the true minimum took too long, so it may not be the shortest{stop}.",
                if n == 1 { "1 game".to_string() } else { format!("{n} games") }, s, self.lower_bound
            ),
            (Some(_), Mode::Realistic) => {
                let mut m = format!(
                    "Found {}, ranked by how plausible the moves are.",
                    if n == 1 { "1 natural-looking game".to_string() } else { format!("{n} natural-looking games") }
                );
                if self.proven {
                    m += &format!(" The shortest possible game is {} plies.", self.lower_bound);
                }
                m + stop
            }
        }
    }
}

pub fn solve(
    req: &SolveRequest,
    progress: &mut dyn FnMut(&ProgressInfo) -> bool,
) -> Result<SolveReport, String> {
    let t0 = Instant::now();
    let start = parse_start(req.start_fen.as_deref())?;
    let tgt = Target::parse(&req.target_fen, &req.match_opts)?;
    let an = reach::analyze(&start, &tgt);
    let reach = an.reach.clone();
    let mut nothing = |_: &ProgressInfo| true;
    let _ = &mut nothing;
    let heur = an.heur.filter(|_| reach.possible);
    let Some(heur) = heur else {
        return Ok(SolveReport {
            status: Status::Impossible,
            message: format!("This can't happen in a legal game: {}", reach.reasons.join(" ")),
            reachability: reach,
            solutions: vec![],
            shortest_plies: None,
            proven_shortest: false,
            shortest_game_count: None,
            plan_count: None,
            nodes: 0,
            elapsed_ms: t0.elapsed().as_millis() as u64,
            proven_lower_bound: 0,
            method: String::new(),
        });
    };
    let mut eng = Engine::new(start, tgt, heur, req, progress, t0);
    let total = req.time_limit_ms.max(100);
    let mut extra = ReportExtra {
        mode: req.mode,
        proven: false,
        exhausted: false,
        count: None,
        plans: None,
        lower_bound: reach.lower_bound_plies,
        max_plies: eng.max_plies,
    };
    match req.mode {
        Mode::Shortest => {
            eng.phase = "shortest";
            eng.set_phase_deadline(total * 55 / 100);
            match eng.ida() {
                IdaResult::Found(b) => {
                    extra.proven = true;
                    extra.lower_bound = b;
                    eng.base = b;
                    if let Some(first) = eng.first.take() {
                        eng.add_solution(&first, "exact");
                    }
                    if !eng.cancelled {
                        let left = eng.time_left_ms();
                        let (c, p) = eng.enumerate_shortest(b, left, true);
                        extra.count = c;
                        extra.plans = p;
                    }
                }
                IdaResult::Exhausted(b) => {
                    extra.exhausted = true;
                    extra.lower_bound = b;
                }
                IdaResult::Aborted(b) => {
                    extra.lower_bound = b;
                    eng.base = b;
                    if !eng.cancelled {
                        eng.phase = "long search";
                        eng.set_phase_deadline(eng.time_left_ms());
                        eng.long_search(b, 0.0);
                    }
                }
            }
        }
        Mode::Realistic => {
            eng.phase = "shortest";
            eng.set_phase_deadline(total * 25 / 100);
            let res = eng.ida();
            let base = match res {
                IdaResult::Found(b) => {
                    extra.lower_bound = b;
                    extra.proven = true;
                    eng.base = b;
                    if let Some(first) = eng.first.take() {
                        eng.add_solution(&first, "exact");
                    }
                    if !eng.cancelled {
                        let budget = eng.time_left_ms() * 35 / 100;
                        eng.enumerate_shortest(b, budget, false);
                    }
                    b
                }
                IdaResult::Exhausted(b) => {
                    extra.exhausted = true;
                    extra.lower_bound = b;
                    b
                }
                IdaResult::Aborted(b) => {
                    extra.lower_bound = b;
                    eng.base = b;
                    b
                }
            };
            if !extra.exhausted && !eng.cancelled {
                eng.phase = "realistic";
                let left = eng.time_left_ms();
                eng.set_phase_deadline(if eng.found.is_empty() { left * 6 / 10 } else { left });
                eng.realistic_search(base);
                if eng.found.is_empty() && !eng.cancelled {
                    eng.phase = "long search";
                    eng.set_phase_deadline(eng.time_left_ms());
                    eng.long_search(base, 0.0);
                }
            }
        }
    }
    Ok(eng.finish(reach, extra))
}
