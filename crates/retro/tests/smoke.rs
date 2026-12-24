//! Fast smoke tests (well under a second each). The full suite is `examples/bench.rs`.

use retro::{check_reachability, solve, MatchOptions, Mode, SolveRequest, Status};

fn req(target: &str, mode: Mode) -> SolveRequest {
    SolveRequest {
        start_fen: None,
        target_fen: target.into(),
        mode,
        max_solutions: 3,
        time_limit_ms: 3000,
        max_plies: None,
        match_opts: MatchOptions::default(),
    }
}

#[test]
fn bongcloud_is_six_plies_and_unique() {
    let r = req("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w - - 4 4", Mode::Shortest);
    let mut live = 0;
    let rep = solve(&r, &mut |p| {
        live += p.new_solutions.len();
        true
    })
    .unwrap();
    assert_eq!(rep.status, Status::Solved);
    assert_eq!(rep.shortest_plies, Some(6));
    assert!(rep.proven_shortest);
    assert_eq!(rep.shortest_game_count, Some(1));
    assert_eq!(rep.solutions[0].san, ["e4", "e5", "Ke2", "Ke7", "Ke1", "Ke8"]);
    assert!(live >= 1);
}

#[test]
fn impossible_has_reasons() {
    let r = check_reachability(None, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1", &MatchOptions::default()).unwrap();
    assert!(!r.possible);
    assert!(r.reasons.iter().any(|s| s.contains("9 pawns")));
}

#[test]
fn bad_input_is_an_error_not_a_panic() {
    assert!(solve(&req("nonsense", Mode::Shortest), &mut |_| true).is_err());
    let mut r = req("8/8/8/8/8/8/8/8 w - - 0 1", Mode::Shortest);
    r.match_opts.any_squares = vec!["z9".into()];
    assert!(solve(&r, &mut |_| true).is_err());
    let r = req("8/8/8/8/8/8/8/8 w - - 0 1", Mode::Realistic);
    let rep = solve(&r, &mut |_| true).unwrap();
    assert_eq!(rep.status, Status::Impossible);
}

#[test]
fn a_to_b_and_cancel() {
    let mut r = req("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2", Mode::Shortest);
    r.start_fen = Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into());
    let rep = solve(&r, &mut |_| true).unwrap();
    assert_eq!(rep.shortest_plies, Some(2));
    // Stopping straight away still returns a well-formed report.
    let r = req("r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4", Mode::Realistic);
    let rep = solve(&r, &mut |_| false).unwrap();
    assert!(rep.message.contains("stopped"));
    let js = serde_json::to_string(&rep).unwrap();
    assert!(js.contains("\"proven_lower_bound\""));
}

#[test]
fn castling_notes_are_merged() {
    let r = check_reachability(None, "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w - - 4 4", &MatchOptions::default()).unwrap();
    let n: Vec<&String> = r.notes.iter().filter(|n| n.contains("castling right")).collect();
    assert_eq!(n.len(), 1, "{:?}", r.notes);
    assert!(n[0].starts_with("All four castling rights were lost"));
}

#[test]
fn oracle_cache_switches_targets() {
    use retro::{children_bounds, feasible_within, lower_bound, Verdict};
    let o = MatchOptions::default();
    let t1 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w - - 4 4"; // bongcloud x2, 6 plies
    let t2 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"; // 1.e4 e5, 2 plies
    assert_eq!(lower_bound(None, t1, &o).unwrap(), Some(6));
    assert_eq!(lower_bound(None, t2, &o).unwrap(), Some(2));
    let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    let f = feasible_within(start, t1, 6, &o, 100_000).unwrap();
    assert_eq!(f.verdict, Verdict::Yes);
    assert_eq!(f.plies, Some(6));
    assert_eq!(feasible_within(start, t1, 4, &o, 100_000).unwrap().verdict, Verdict::No);
    let kids = children_bounds(start, t2, &o).unwrap();
    assert_eq!(kids.len(), 20);
    assert_eq!(kids.iter().find(|k| k.uci == "e2e4").unwrap().lower_bound, Some(1));
    assert_eq!(kids.iter().find(|k| k.uci == "d2d4").unwrap().lower_bound, None);
    let kids = children_bounds("rnbqkbnr/pppp1ppp/8/4p3/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 2", t2, &o);
    assert!(kids.is_ok());
    assert!(children_bounds("junk", t2, &o).is_err());
}
