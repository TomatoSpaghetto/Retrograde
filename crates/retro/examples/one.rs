//! Solve one FEN from the command line: cargo run --profile quick --example one -- "<fen>" [ms] [start fen]
use retro::{solve, MatchOptions, Mode, SolveRequest};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let req = SolveRequest {
        start_fen: a.get(3).cloned(),
        target_fen: a[1].clone(),
        mode: if std::env::var("REAL").is_ok() { Mode::Realistic } else { Mode::Shortest },
        max_solutions: 5,
        time_limit_ms: a.get(2).and_then(|s| s.parse().ok()).unwrap_or(5000),
        max_plies: None,
        match_opts: MatchOptions::default(),
    };
    let mut last = String::new();
    let rep = solve(&req, &mut |p| {
        if p.phase != last { eprintln!("  [{:>6} ms] phase {} bound {} nodes {}", p.elapsed_ms, p.phase, p.current_bound, p.nodes); last = p.phase.clone(); }
        true
    }).unwrap();
    println!("{}", serde_json::to_string_pretty(&rep).unwrap());
}
