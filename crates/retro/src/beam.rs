//! Beam search: finds valid (not necessarily shortest) games when the optimal search is too slow,
//! and natural-looking games in realistic mode (each ply costs 1 + λ·badness).

use std::collections::{HashMap, HashSet};

use shakmaty::{Chess, Move, Position};

use crate::plaus::{self, PlyCtx};
use crate::search::Engine;
use crate::util::move_key;

pub(crate) struct BeamParams {
    pub width: usize,
    pub max_depth: u32,
    pub lambda: f32,
    pub w_h: f32,
    pub jitter: f32,
    pub seed: u64,
    /// Keep searching this many plies after the first game is found (to collect alternatives).
    pub extra_depth: u32,
}

struct BNode {
    pos: Chess,
    g: f32,
    ctx: PlyCtx,
    idx: u32, // index into the level's path record
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 40) as f32 / (1u64 << 24) as f32
    }
}

impl<'p> Engine<'p> {
    /// One beam run. Returns the number of new plans found.
    pub(crate) fn beam(&mut self, p: &BeamParams, taboo: &HashMap<u64, f32>) -> usize {
        let mut rng = Rng(p.seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut levels: Vec<Vec<(u32, Move)>> = Vec::new();
        let ctx0 = PlyCtx { ply: self.start_ply, ..Default::default() };
        let mut cur = vec![BNode { pos: self.start.clone(), g: 0.0, ctx: ctx0, idx: 0 }];
        let mut seen: HashSet<u64> = HashSet::new();
        seen.insert(Self::hash(&self.start));
        let mut added = 0;
        let mut stop_at: Option<u32> = None;
        if self.tgt.matches(&self.start) {
            if self.add_solution(&[], "beam") {
                added += 1;
            }
            return added;
        }
        for depth in 0..p.max_depth {
            if self.aborted() {
                break;
            }
            if let Some(s) = stop_at {
                if depth >= s {
                    break;
                }
            }
            self.bound = depth + 1;
            let remaining = p.max_depth - depth;
            let mut cand: Vec<(f32, BNode, u32, Move)> = Vec::with_capacity(cur.len() * 32);
            let mut index: HashMap<u64, usize> = HashMap::with_capacity(cur.len() * 32);
            let mut goals: Vec<(u32, Move)> = Vec::new();
            for (ni, node) in cur.iter().enumerate() {
                if self.tick() {
                    break;
                }
                let turn = node.pos.turn();
                for m in self.moves(&node.pos) {
                    let mut c = node.pos.clone();
                    c.play_unchecked(m);
                    let ev = self.heur.eval(&c);
                    if ev.plies > remaining - 1 {
                        continue;
                    }
                    if ev.plies == 0 && self.tgt.matches(&c) {
                        goals.push((ni as u32, m));
                        continue;
                    }
                    let h = Self::hash(&c);
                    if seen.contains(&h) {
                        continue;
                    }
                    let mut cost = 1.0;
                    if p.lambda > 0.0 {
                        cost += p.lambda * plaus::badness(&node.pos, m, &c, &node.ctx);
                    }
                    if !taboo.is_empty() {
                        if let Some(t) = taboo.get(&move_key(turn, m)) {
                            cost += t;
                        }
                    }
                    let g = node.g + cost;
                    let score = g
                        + p.w_h * (ev.plies as f32 + 0.25 * ev.work() as f32)
                        + p.jitter * rng.next();
                    match index.get(&h) {
                        Some(&i) => {
                            if score < cand[i].0 {
                                let ctx = node.ctx.after(&node.pos, m);
                                cand[i] = (score, BNode { pos: c, g, ctx, idx: 0 }, ni as u32, m);
                            }
                        }
                        None => {
                            index.insert(h, cand.len());
                            let ctx = node.ctx.after(&node.pos, m);
                            cand.push((score, BNode { pos: c, g, ctx, idx: 0 }, ni as u32, m));
                        }
                    }
                }
            }
            // Record games found at this depth.
            for &(ni, m) in &goals {
                let mut moves = vec![m];
                let mut i = cur[ni as usize].idx;
                for lvl in levels.iter().rev() {
                    let (parent, mv) = lvl[i as usize];
                    moves.push(mv);
                    i = parent;
                }
                moves.reverse();
                if self.add_solution(&moves, "beam") {
                    added += 1;
                }
            }
            if !goals.is_empty() && stop_at.is_none() {
                stop_at = Some(depth + 1 + p.extra_depth);
            }
            if self.found.len() >= self.max_solutions && p.extra_depth == 0 {
                break;
            }
            if cand.is_empty() || self.aborted() {
                break;
            }
            if cand.len() > p.width {
                cand.select_nth_unstable_by(p.width, |a, b| a.0.partial_cmp(&b.0).unwrap());
                cand.truncate(p.width);
            }
            let mut rec = Vec::with_capacity(cand.len());
            let mut next = Vec::with_capacity(cand.len());
            for (k, (_, mut node, parent, m)) in cand.into_iter().enumerate() {
                seen.insert(Self::hash(&node.pos));
                rec.push((cur[parent as usize].idx, m));
                node.idx = k as u32;
                next.push(node);
            }
            levels.push(rec);
            cur = next;
        }
        added
    }

    /// Shortens a game by optimally re-solving windows of it and splicing in shorter segments.
    pub(crate) fn shorten(&mut self, mut game: Vec<Move>) -> Vec<Move> {
        let mut improved = true;
        while improved && !self.aborted() {
            improved = false;
            for win in [8usize, 12, 16, 20] {
                if win > game.len() || self.aborted() {
                    break;
                }
                let mut positions = Vec::with_capacity(game.len() + 1);
                let mut p = self.start.clone();
                positions.push(p.clone());
                for &m in &game {
                    p.play_unchecked(m);
                    positions.push(p.clone());
                }
                let mut i = 0;
                while i + win <= game.len() && !self.aborted() {
                    let budget = (self.time_left_ms() / 8).clamp(10, 300);
                    if let Some(seg) =
                        crate::search::sub_shortest(&positions[i], &positions[i + win], win as u32 - 1, budget)
                    {
                        let mut g = game[..i].to_vec();
                        g.extend_from_slice(&seg);
                        g.extend_from_slice(&game[i + win..]);
                        if g.len() < game.len() && crate::util::verify(&self.start, &g, &self.tgt).is_some() {
                            game = g;
                            improved = true;
                            break;
                        }
                    }
                    self.tick();
                    i += win / 2;
                }
                if improved {
                    break;
                }
            }
        }
        game
    }

    /// Shortest-mode fallback for positions too deep for the optimal search.
    pub(crate) fn long_search(&mut self, lb: u32, _lambda: f32) {
        let max_depth = (lb + 80).min(self.max_plies).max(lb);
        let mut width = 300;
        let mut seed = 1;
        let taboo = HashMap::new();
        while !self.aborted() && self.found.len() < self.max_solutions {
            let p = BeamParams {
                width,
                max_depth,
                lambda: 0.0,
                w_h: 1.0,
                jitter: 0.6,
                seed,
                extra_depth: 0,
            };
            let before = self.found.len();
            self.beam(&p, &taboo);
            // Squeeze wasted moves out of what the beam found.
            let mut k = before;
            while k < self.found.len() && !self.aborted() {
                let g = self.found[k].moves.clone();
                let s = self.shorten(g.clone());
                if s.len() < g.len() {
                    self.add_solution(&s, "beam");
                }
                k += 1;
            }
            if !self.found.is_empty() && width >= 4000 {
                break;
            }
            width = (width * 2).min(16_000);
            seed += 1;
        }
    }

    /// Realistic mode: several beam runs with plausibility costs and a taboo on moves already used,
    /// so the candidates differ in plan.
    pub(crate) fn realistic_search(&mut self, base: u32) {
        let max_depth = (base + 16).min(self.max_plies).max(base);
        let mut taboo: HashMap<u64, f32> = HashMap::new();
        let lambdas = [0.8f32, 0.5, 1.2, 0.8, 0.6, 1.0];
        let mut run = 0usize;
        let mut width = 250;
        let want = (self.max_solutions * 2).max(6);
        while !self.aborted() && self.found.len() < want {
            let lambda = lambdas[run % lambdas.len()];
            let p = BeamParams {
                width,
                max_depth,
                lambda,
                w_h: 1.3,
                jitter: 0.4,
                seed: run as u64 + 11,
                extra_depth: 2,
            };
            let before = self.found.len();
            let n = self.beam(&p, &taboo);
            // Penalise the moves of what we found so the next run looks for other plans.
            for f in &self.found[before..] {
                let mut turn = self.start.turn();
                for &m in &f.moves {
                    *taboo.entry(move_key(turn, m)).or_insert(0.0) += 0.2;
                    turn = !turn;
                }
            }
            run += 1;
            if n == 0 {
                width = (width * 2).min(8_000);
                if width == 8_000 && run > 12 {
                    break;
                }
            }
        }
    }
}
