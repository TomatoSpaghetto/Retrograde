//! Deterministic benchmark / regression suite.
//!
//!   cargo run --profile quick --example bench            # everything
//!   cargo run --profile quick --example bench -- gen     # only cases whose group contains "gen"
//!
//! Groups: known, gen, impossible, ab, wild, realistic, oracle, brute.

use std::collections::HashMap;
use std::time::Instant;

use retro::plaus::{badness, PlyCtx};
use retro::util::{fen, replay};
use retro::{check_reachability, solve, MatchOptions, Mode, SolveReport, SolveRequest, Status};
use shakmaty::{fen::Fen, san::San, zobrist::Zobrist64, CastlingMode, Chess, EnPassantMode, Move, Position};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn f(&mut self) -> f32 {
        (self.next() >> 40) as f32 / (1u64 << 24) as f32
    }
}

fn play_san(pos: &Chess, sans: &str) -> Chess {
    let mut p = pos.clone();
    for s in sans.split_whitespace() {
        let s = s.trim_end_matches(|c| c == '+' || c == '#');
        if s.ends_with('.') || s.chars().next().unwrap().is_ascii_digit() {
            continue;
        }
        let m = San::from_ascii(s.as_bytes()).unwrap().to_move(&p).unwrap();
        p.play_unchecked(m);
    }
    p
}

/// Semi-sensible random game: moves sampled with probability ~ exp(-k * badness).
fn gen_game(seed: u64, plies: usize, k: f32) -> Option<Vec<Move>> {
    let mut rng = Rng(seed.wrapping_mul(0x2545_F491_4F6C_DD1D) | 1);
    let mut pos = Chess::default();
    let mut ctx = PlyCtx::default();
    let mut moves = Vec::new();
    for _ in 0..plies {
        let legal = pos.legal_moves();
        let mut opts: Vec<(f32, Move, Chess)> = Vec::new();
        for m in legal {
            let mut c = pos.clone();
            c.play_unchecked(m);
            if c.is_game_over() {
                continue;
            }
            let w = (-k * badness(&pos, m, &c, &ctx)).exp();
            opts.push((w, m, c));
        }
        if opts.is_empty() {
            return None;
        }
        let total: f32 = opts.iter().map(|o| o.0).sum();
        let mut x = rng.f() * total;
        let mut pick = opts.len() - 1;
        for (i, o) in opts.iter().enumerate() {
            x -= o.0;
            if x <= 0.0 {
                pick = i;
                break;
            }
        }
        let (_, m, c) = opts.swap_remove(pick);
        ctx = ctx.after(&pos, m);
        moves.push(m);
        pos = c;
    }
    Some(moves)
}

fn final_pos(moves: &[Move]) -> Chess {
    let mut p = Chess::default();
    for &m in moves {
        p.play_unchecked(m);
    }
    p
}

fn run(req: &SolveRequest) -> (SolveReport, f64, usize) {
    let t = Instant::now();
    let mut live = 0usize;
    let mut cb = |p: &retro::ProgressInfo| {
        live += p.new_solutions.len();
        true
    };
    let rep = solve(req, &mut cb).expect("solve error");
    (rep, t.elapsed().as_secs_f64(), live)
}

fn req(start: Option<String>, target: String, mode: Mode, ms: u64) -> SolveRequest {
    SolveRequest {
        start_fen: start,
        target_fen: target,
        mode,
        max_solutions: 5,
        time_limit_ms: ms,
        max_plies: None,
        match_opts: MatchOptions::default(),
    }
}

struct Tally {
    pass: usize,
    fail: usize,
    rows: Vec<String>,
}

impl Tally {
    fn check(&mut self, name: &str, ok: bool, detail: String) {
        if ok {
            self.pass += 1;
        } else {
            self.fail += 1;
        }
        let line = format!("{} {:<38} {}", if ok { "PASS" } else { "FAIL" }, name, detail);
        println!("{line}");
        self.rows.push(line);
    }
}

fn verify_all(rep: &SolveReport, start: &Chess, target_fen: &str, opts: &MatchOptions) -> bool {
    // Independent check: replay each game and compare with the target via a fresh parse.
    let tgt: Chess = Fen::from_ascii(target_fen.as_bytes())
        .ok()
        .and_then(|f| f.into_position(CastlingMode::Standard).ok())
        .unwrap_or_default();
    rep.solutions.iter().all(|s| {
        let Ok(end) = replay(start, &s.uci) else { return false };
        if s.uci.len() as u32 != s.plies || s.san.len() != s.uci.len() {
            return false;
        }
        if opts.any_squares.is_empty() && !opts.pieces_anywhere {
            end.board() == tgt.board()
                && end.turn() == tgt.turn()
                && end.castles().castling_rights() == tgt.castles().castling_rights()
        } else {
            true
        }
    })
}

fn summary(rep: &SolveReport, secs: f64) -> String {
    format!(
        "{:>6.2}s {:>10} nodes  found={:<4} proven={:<5} count={:<10} plans={:<8} n={} [{}]",
        secs,
        rep.nodes,
        rep.shortest_plies.map(|p| p.to_string()).unwrap_or("-".into()),
        rep.proven_shortest,
        rep.shortest_game_count.map(|p| p.to_string()).unwrap_or("-".into()),
        rep.plan_count.map(|p| p.to_string()).unwrap_or("-".into()),
        rep.solutions.len(),
        rep.method
    )
}

fn main() {
    let filter = std::env::args().nth(1).unwrap_or_default();
    let on = |g: &str| filter.is_empty() || g.contains(&filter);
    let mut t = Tally { pass: 0, fail: 0, rows: vec![] };
    let t_all = Instant::now();
    let init = Chess::default();

    if on("known") {
        let cases: &[(&str, &str, u32)] = &[
            ("start position", "", 0),
            ("1.e4", "e4", 1),
            ("bongcloud x2", "e4 e5 Ke2 Ke7 Ke1 Ke8", 6),
            ("fool's mate", "f3 e5 g4 Qh4", 4),
            ("italian + O-O", "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6", 8),
            ("scandinavian Qxd5", "e4 d5 exd5 Qxd5", 4),
            ("en passant pos", "e4 Nf6 e5 d5", 4),
        ];
        for &(name, line, expect) in cases {
            let target = fen(&play_san(&init, line));
            let r = req(None, target.clone(), Mode::Shortest, 5000);
            let (rep, secs, live) = run(&r);
            let ok = rep.status == Status::Solved
                && rep.proven_shortest
                && rep.shortest_plies == Some(expect)
                && verify_all(&rep, &init, &target, &r.match_opts)
                && live >= 1;
            t.check(&format!("known/{name}"), ok, format!("expect {expect:<3} {}", summary(&rep, secs)));
        }
    }

    if on("gen") {
        for &(plies, seeds, ms) in &[(4usize, 3u64, 3000u64), (8, 3, 3000), (12, 3, 4000), (16, 2, 5000), (20, 2, 6000), (30, 1, 8000), (40, 1, 10000)] {
            for s in 0..seeds {
                let Some(moves) = gen_game(1000 + plies as u64 * 31 + s, plies, 2.0) else { continue };
                let target = fen(&final_pos(&moves));
                if std::env::var("SHOW_FEN").is_ok() {
                    println!("     {target}");
                }
                let r = req(None, target.clone(), Mode::Shortest, ms);
                let (rep, secs, _) = run(&r);
                let ok = rep.status == Status::Solved
                    && rep.shortest_plies.map_or(false, |p| p as usize <= plies)
                    && verify_all(&rep, &init, &target, &r.match_opts);
                t.check(&format!("gen/{plies} plies seed {s}"), ok, format!("N={plies:<3} {}", summary(&rep, secs)));
            }
        }
    }

    if on("impossible") {
        let cases: &[(&str, &str, &str)] = &[
            ("9 white pawns", "rnbqkbnr/pppppppp/8/8/4P3/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1", "pawns"),
            ("pawn on back rank", "rnbqkbnP/pppppppp/8/8/8/8/PPPPPPP1/RNBQKBNR b KQkq - 0 1", "rank"),
            ("side not to move in check", "rnbqkbnr/ppppp1pp/8/5p1Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 0 1", "check"),
            ("capture with nothing missing", "rnbqkbnr/pppppppp/8/8/8/P7/P1PPPPPP/RNBQKBNR b KQkq - 0 1", "captur"),
            ("two light bishops, all pawns", "rnbqkbnr/pppppppp/8/8/8/4B3/PPPPPPPP/RN1QKBNR b KQkq - 0 1", "bishop"),
            ("regained castling", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "castl"),
            ("trapped bishop captured", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RN1QKBNR w KQkq - 0 1", "boxed"),
            ("triple check", "4k3/8/5N2/1B6/8/8/8/K3R3 b - - 0 1", "check"),
        ];
        for (i, &(name, target, needle)) in cases.iter().enumerate() {
            let (start, opts) = if i == 5 {
                // Start without castling rights; target asks for them.
                (Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1".to_string()), MatchOptions::default())
            } else if i == 6 {
                // Bishop c1 missing, b2/d2 never moved: Black needs a piece that can reach c1.
                (None, MatchOptions::default())
            } else {
                (None, MatchOptions::default())
            };
            let t0 = Instant::now();
            let reach = check_reachability(start.as_deref(), target, &opts).unwrap();
            let secs = t0.elapsed().as_secs_f64();
            let text = format!("{} {}", reach.reasons.join(" | "), reach.notes.join(" | ")).to_lowercase();
            let ok = if i == 6 {
                // This one is possible (a knight can capture on c1); the note must explain it.
                reach.possible && text.contains(needle)
            } else {
                !reach.possible && text.contains(needle)
            };
            t.check(&format!("impossible/{name}"), ok, format!("{secs:.3}s possible={} :: {}", reach.possible, if reach.possible { reach.notes.join(" | ") } else { reach.reasons.join(" | ") }));
        }
    }

    if on("ab") {
        // A -> B where B is reached from A by a known line.
        let a = play_san(&init, "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O");
        let lines = [("ruy +6", "h3 Na5 Bc2 c5 d4 Qc7"), ("ruy +10", "h3 Nb8 d4 Nbd7 c4 c6 cxb5 axb5 Nc3 Bb7")];
        for (name, line) in lines {
            let b = play_san(&a, line);
            let n = line.split_whitespace().count();
            let r = req(Some(fen(&a)), fen(&b), Mode::Shortest, 6000);
            let (rep, secs, _) = run(&r);
            let ok = rep.status == Status::Solved
                && rep.shortest_plies.map_or(false, |p| p as usize <= n)
                && verify_all(&rep, &a, &fen(&b), &r.match_opts);
            t.check(&format!("ab/{name}"), ok, format!("N={n:<3} {}", summary(&rep, secs)));
        }
        // Impossible A -> B: pawn would have to move backwards.
        let b = play_san(&init, "e4");
        let reach = check_reachability(Some(&fen(&a)), &fen(&b), &MatchOptions::default()).unwrap();
        t.check("ab/pawns backwards", !reach.possible, reach.reasons.join(" | "));
    }

    if on("wild") {
        // Middlegame A -> "rook + pawns vs rook + pawns" with pieces anywhere.
        let a = play_san(&init, "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 Nbd7 Rc1 c6 Bd3 dxc4 Bxc4 Nd5 Bxe7 Qxe7");
        // B: same kings/pawns as a plausible simplification, material R vs R.
        let mut b = a.clone();
        let simplify = "O-O Nxc3 Rxc3 e5 Qc2 exd4 exd4 Nf6 Re1 Qd8 Ne5 Be6 Bxe6 fxe6 Qb3 Qd5 Qxd5 Nxd5 Rb3 b6";
        b = play_san(&b, simplify);
        let bfen = fen(&b);
        // Keep only kings, pawns and one rook each in the target; let pieces stand anywhere.
        let mut setup = Fen::from_ascii(bfen.as_bytes()).unwrap().into_setup();
        let keep_roles = |r: shakmaty::Role| matches!(r, shakmaty::Role::King | shakmaty::Role::Pawn);
        let mut rooks_kept = [0; 2];
        for sq in setup.board.occupied() {
            let p = setup.board.piece_at(sq).unwrap();
            if keep_roles(p.role) {
                continue;
            }
            let ci = if p.color == shakmaty::Color::White { 0 } else { 1 };
            if p.role == shakmaty::Role::Rook && rooks_kept[ci] == 0 {
                rooks_kept[ci] += 1;
                continue;
            }
            setup.board.discard_piece_at(sq);
        }
        setup.castling_rights = shakmaty::Bitboard::EMPTY;
        let target = Fen::try_from_setup(setup).unwrap_or_else(|e| e.ignore()).to_string();
        let opts = MatchOptions { pieces_anywhere: true, ignore_side_to_move: true, ..Default::default() };
        let mut r = req(Some(fen(&a)), target.clone(), Mode::Shortest, 12000);
        r.match_opts = opts.clone();
        let (rep, secs, _) = run(&r);
        let ok = rep.status == Status::Solved && verify_all(&rep, &a, &target, &opts);
        t.check("wild/QGD -> R+P vs R+P (anywhere)", ok, format!("ref={} {}", simplify.split_whitespace().count(), summary(&rep, secs)));

        // A -> B with wildcard squares: Ruy Lopez, B = A + 6 plies but queen/knight squares don't matter.
        let ra = play_san(&init, "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O");
        let rb = play_san(&ra, "h3 Na5 Bc2 c5 d4 Qc7");
        let mut r = req(Some(fen(&ra)), fen(&rb), Mode::Shortest, 4000);
        r.match_opts = MatchOptions { any_squares: vec!["a5".into(), "c6".into(), "c7".into(), "d8".into()], ..Default::default() };
        let (rep, secs, _) = run(&r);
        let ok = rep.status == Status::Solved && rep.proven_shortest && rep.shortest_plies.map_or(false, |p| p <= 6);
        t.check("wild/ruy A->B, 4 any-squares", ok, format!("ref=6   {}", summary(&rep, secs)));

        // Wildcard squares: after 1.e4 e5 2.Nf3, ignore what's on f3/g1 (knight may or may not have moved).
        let tpos = play_san(&init, "e4 e5 Nf3 Nc6");
        let mut r = req(None, fen(&tpos), Mode::Shortest, 3000);
        r.match_opts = MatchOptions { any_squares: vec!["f3".into(), "g1".into(), "c6".into(), "b8".into()], ..Default::default() };
        let (rep, secs, _) = run(&r);
        let ok = rep.status == Status::Solved && rep.proven_shortest && rep.shortest_plies == Some(2);
        t.check("wild/open game, knights anywhere(sq)", ok, format!("expect 2   {}", summary(&rep, secs)));

        // Pieces anywhere from the start: White to have the same material but a bishop moved.
        let tpos = play_san(&init, "e4 e5 Bc4 Bc5");
        let mut r = req(None, fen(&tpos), Mode::Shortest, 3000);
        r.match_opts = MatchOptions { pieces_anywhere: true, ..Default::default() };
        let (rep, secs, _) = run(&r);
        let ok = rep.status == Status::Solved && rep.proven_shortest && rep.shortest_plies == Some(2);
        t.check("wild/pieces anywhere, pawns exact", ok, format!("expect 2   {}", summary(&rep, secs)));
    }

    if on("realistic") {
        for (name, line) in [
            ("italian", "e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O"),
            ("qgd", "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6"),
        ] {
            let target = fen(&play_san(&init, line));
            let mut r = req(None, target.clone(), Mode::Realistic, 6000);
            r.max_solutions = 10;
            let (rep, secs, _) = run(&r);
            let best = rep.solutions.first().map(|s| s.san.join(" ")).unwrap_or_default();
            let ok = rep.status == Status::Solved && verify_all(&rep, &init, &target, &r.match_opts) && rep.solutions.len() >= 2;
            t.check(
                &format!("realistic/{name}"),
                ok,
                format!(
                    "{} scores={:?}\n       best: {}",
                    summary(&rep, secs),
                    rep.solutions.iter().map(|s| s.score as i32).collect::<Vec<_>>(),
                    best
                ),
            );
        }
    }

    if on("oracle") {
        use retro::{children_bounds, feasible_within, lower_bound, Verdict};
        let line = "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7 Qd2 O-O O-O-O Nbd7 g4 b5 g5 b4";
        let target = fen(&play_san(&init, line));
        let opts = MatchOptions::default();
        let n = line.split_whitespace().count() as u32;
        // Cold call (builds the cache), then the walk.
        let t0 = Instant::now();
        let lb0 = lower_bound(None, &target, &opts).unwrap();
        let cold = t0.elapsed().as_secs_f64() * 1000.0;
        let kids = children_bounds(&fen(&init), &target, &opts).unwrap();
        let a3 = kids.iter().find(|k| k.uci == "a2a3").unwrap().lower_bound;
        let e4 = kids.iter().find(|k| k.uci == "e2e4").unwrap().lower_bound;
        t.check("oracle/children_bounds at start", a3.is_none() && e4.map_or(false, |b| b <= n - 1), format!("lb0={lb0:?} e2e4={e4:?} a2a3={a3:?} cold lower_bound {cold:.1}ms"));
        let mut pos = init.clone();
        let (mut cb_ms, mut fw_ms, mut fw_nodes) = (Vec::new(), Vec::new(), Vec::new());
        let mut ok = true;
        let mut verdicts: HashMap<String, usize> = HashMap::new();
        for (i, san) in line.split_whitespace().enumerate() {
            let remaining = n - i as u32;
            let t0 = Instant::now();
            let kids = children_bounds(&fen(&pos), &target, &opts).unwrap();
            cb_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
            let m = San::from_ascii(san.as_bytes()).unwrap().to_move(&pos).unwrap();
            let u = retro::util::uci(m);
            let k = kids.iter().find(|k| k.uci == u).unwrap();
            ok &= k.lower_bound.map_or(false, |b| b <= remaining - 1);
            let mut child = pos.clone();
            child.play_unchecked(m);
            let t0 = Instant::now();
            let f = feasible_within(&fen(&child), &target, remaining - 1, &opts, 200_000).unwrap();
            fw_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
            fw_nodes.push(f.nodes);
            ok &= f.verdict != Verdict::No;
            *verdicts.entry(format!("{:?}", f.verdict)).or_default() += 1;
            pos = child;
        }
        let stat = |v: &mut Vec<f64>| {
            v.sort_by(|a, b| a.partial_cmp(b).unwrap());
            format!("median {:.2}ms max {:.1}ms", v[v.len() / 2], v[v.len() - 1])
        };
        t.check("oracle/walk 24-ply Najdorf", ok, format!("children_bounds {} | feasible_within(200k nodes) {} | verdicts {:?} | max nodes {}", stat(&mut cb_ms), stat(&mut fw_ms), verdicts, fw_nodes.iter().max().unwrap()));
        let t0 = Instant::now();
        let yes = feasible_within(&fen(&init), &target, n, &opts, 5_000_000).unwrap();
        let t1 = t0.elapsed().as_secs_f64();
        let t0 = Instant::now();
        let no = feasible_within(&fen(&init), &target, n - 2, &opts, 5_000_000).unwrap();
        let t2 = t0.elapsed().as_secs_f64();
        let replay_ok = yes.verdict == Verdict::Yes && retro::util::replay(&init, &yes.line)
            .map(|p| fen(&p).split(' ').take(4).eq(target.split(' ').take(4)))
            .unwrap_or(false);
        t.check("oracle/feasible_within from start", replay_ok && no.verdict == Verdict::No, format!("<= {n}: {:?} {:?} plies {:.2}s {} nodes; <= {}: {:?} {:.2}s {} nodes", yes.verdict, yes.plies, t1, yes.nodes, n - 2, no.verdict, t2, no.nodes));
        let lb1 = lower_bound(None, &target, &opts).unwrap();
        t.check("oracle/lower_bound tightens with use", lb1 >= lb0 && lb1 == Some(n), format!("before {lb0:?} after {lb1:?}"));
    }

    if on("brute") {
        // Breadth-first enumeration of every position up to 5 plies, with path counts.
        let t0 = Instant::now();
        let key = |p: &Chess| p.zobrist_hash::<Zobrist64>(EnPassantMode::Legal).0;
        let mut depth_of: HashMap<u64, (u32, u64, Chess)> = HashMap::new();
        depth_of.insert(key(&init), (0, 1, init.clone()));
        let mut frontier: Vec<(u64, Chess)> = vec![(key(&init), init.clone())];
        let maxd = 5;
        for d in 1..=maxd {
            let mut next: HashMap<u64, (u64, Chess)> = HashMap::new();
            for (k, p) in &frontier {
                let paths = depth_of[k].1;
                for m in p.legal_moves() {
                    let mut c = p.clone();
                    c.play_unchecked(m);
                    let ck = key(&c);
                    if let Some(e) = depth_of.get(&ck) {
                        if e.0 < d {
                            continue;
                        }
                    }
                    let e = next.entry(ck).or_insert((0, c));
                    e.0 += paths;
                }
            }
            frontier.clear();
            for (k, (paths, c)) in next {
                depth_of.insert(k, (d, paths, c.clone()));
                frontier.push((k, c));
            }
            frontier.sort_by_key(|x| x.0);
        }
        println!("     brute-force BFS to {maxd} plies: {} positions in {:.2}s", depth_of.len(), t0.elapsed().as_secs_f64());
        let mut rng = Rng(77);
        let mut by_depth: Vec<Vec<&(u32, u64, Chess)>> = vec![vec![]; maxd as usize + 1];
        for v in depth_of.values() {
            by_depth[v.0 as usize].push(v);
        }
        for list in by_depth.iter_mut() {
            list.sort_by_key(|v| key(&v.2));
        }
        let mut agree = 0;
        let mut total = 0;
        let mut worst = 0.0f64;
        let mut msgs = Vec::new();
        for d in 2..=maxd as usize {
            for _ in 0..8 {
                let v = by_depth[d][(rng.next() % by_depth[d].len() as u64) as usize];
                let target = fen(&v.2);
                let r = req(None, target, Mode::Shortest, 4000);
                let (rep, secs, _) = run(&r);
                worst = worst.max(secs);
                total += 1;
                let ok = rep.proven_shortest && rep.shortest_plies == Some(d as u32) && rep.shortest_game_count == Some(v.1);
                if ok {
                    agree += 1;
                } else {
                    msgs.push(format!("depth {d}: solver {:?}/{:?} count {:?} vs brute {} ({})", rep.shortest_plies, rep.proven_shortest, rep.shortest_game_count, v.1, fen(&v.2)));
                }
            }
        }
        for m in &msgs {
            println!("       {m}");
        }
        t.check("brute/optimality+count (32 positions)", agree == total, format!("{agree}/{total} agree, slowest {worst:.2}s"));
    }

    println!("\n{} passed, {} failed in {:.1}s", t.pass, t.fail, t_all.elapsed().as_secs_f64());
    // JSON shape smoke test.
    let r = req(None, fen(&play_san(&init, "e4 e5")), Mode::Shortest, 1000);
    let (rep, _, _) = run(&r);
    let js = serde_json::to_string(&rep).unwrap();
    assert!(js.contains("\"shortest_game_count\""));
    if t.fail > 0 {
        std::process::exit(1);
    }
}
