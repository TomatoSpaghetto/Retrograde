//! Retrograde chess analysis.
//!
//! * `check_reachability` — static legality / reachability check with human-readable reasons.
//! * `solve` — finds move sequences from a start position (default: the initial position)
//!   to a target position. Used both for "how did we get here?" and for "A → B".
//!
//! Everything here compiles for `wasm32-unknown-unknown` (no threads, `web_time::Instant`).
//! The public types are serialized to JSON for the web UI; see README.md for the shapes.

use serde::{Deserialize, Serialize};

mod beam;
mod hungarian;
mod heur;
mod oracle;
pub mod plaus;
mod reach;
mod search;
mod spec;
mod tables;
pub mod util;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Fewest plies first; proves optimality when possible; can count every shortest game.
    Shortest,
    /// Plausible human-like games (sensible moves preferred), possibly longer than shortest.
    Realistic,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct MatchOptions {
    #[serde(default)]
    pub ignore_side_to_move: bool,
    #[serde(default)]
    pub ignore_castling: bool,
    #[serde(default)]
    pub ignore_en_passant: bool,
    /// Squares (e.g. "a7", "h3") whose content doesn't matter in the target: anything or nothing
    /// may stand there. Pieces drawn on those squares in the target FEN are ignored.
    #[serde(default)]
    pub any_squares: Vec<String>,
    /// When true, only the kings' squares, the pawns' squares and the exact material
    /// (piece counts per type and colour) must match; other pieces may stand anywhere.
    #[serde(default)]
    pub pieces_anywhere: bool,
    /// With `pieces_anywhere`: also require the same number of light- and dark-square bishops.
    #[serde(default)]
    pub bishop_square_colors: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SolveRequest {
    /// FEN of the start position. `None` or empty = standard initial position.
    #[serde(default)]
    pub start_fen: Option<String>,
    pub target_fen: String,
    pub mode: Mode,
    /// How many distinct games to return.
    pub max_solutions: usize,
    pub time_limit_ms: u64,
    /// Optional cap on game length in plies.
    #[serde(default)]
    pub max_plies: Option<u32>,
    #[serde(default)]
    pub match_opts: MatchOptions,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Reachability {
    pub possible: bool,
    /// Why it's impossible (empty when possible).
    pub reasons: Vec<String>,
    /// Facts worth showing even when possible (e.g. "needs 2 promotions", "white's c1 bishop never moved").
    pub notes: Vec<String>,
    /// Admissible lower bound on plies from start to target.
    pub lower_bound_plies: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Solution {
    pub uci: Vec<String>,
    pub san: Vec<String>,
    pub plies: u32,
    /// Solutions that are move-order permutations of the same set of moves share a plan id.
    pub plan_id: u32,
    /// Internal plausibility score, 0..100 (higher = more natural). Not a Stockfish grade.
    pub score: f32,
    /// FEN of the final position reached (useful with wildcard targets).
    #[serde(default)]
    pub final_fen: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// At least one game found.
    Solved,
    /// Statically proven unreachable (see reachability.reasons) or search space exhausted.
    Impossible,
    /// Time ran out before any game was found.
    NotFound,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SolveReport {
    pub status: Status,
    pub reachability: Reachability,
    pub solutions: Vec<Solution>,
    /// Length of the shortest game found (plies).
    pub shortest_plies: Option<u32>,
    /// True when the search proved no shorter game exists.
    pub proven_shortest: bool,
    /// Exact number of distinct games of length `shortest_plies`, when it could be counted.
    pub shortest_game_count: Option<u64>,
    /// Number of distinct plans (sets of moves ignoring order) among the shortest games, when counted.
    pub plan_count: Option<u64>,
    pub nodes: u64,
    pub elapsed_ms: u64,
    /// One-line human summary of what happened.
    pub message: String,
    /// The search proved that no game shorter than this many plies exists.
    #[serde(default)]
    pub proven_lower_bound: u32,
    /// Which search produced the games: "exact" (optimal search), "beam" (heuristic search), or both.
    #[serde(default)]
    pub method: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProgressInfo {
    pub phase: String,
    pub nodes: u64,
    pub elapsed_ms: u64,
    pub current_bound: u32,
    pub solutions_found: usize,
    /// Verified games found since the previous progress call (each game is sent once).
    /// Progress is called right after a game is found, so the UI can show games live and
    /// keep them if the search is stopped. The final SolveReport still has the full list.
    #[serde(default)]
    pub new_solutions: Vec<Solution>,
}

/// One legal move from a position, with an admissible bound on the plies still needed after it.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChildBound {
    pub uci: String,
    pub san: String,
    /// Admissible lower bound on plies from the child position to the target;
    /// None = proven impossible from that child.
    pub lower_bound: Option<u32>,
    /// The child position already matches the target.
    pub reaches_target: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// A path of at most max_plies exists (see `line`).
    Yes,
    /// Proven: no path of at most max_plies plies exists.
    No,
    /// Node limit hit before deciding.
    Unknown,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Feasibility {
    pub verdict: Verdict,
    /// UCI moves of a shortest path, when verdict is yes.
    pub line: Vec<String>,
    /// Its length in plies, when verdict is yes.
    pub plies: Option<u32>,
    pub nodes: u64,
}

/// Every legal move of `fen` with an admissible plies-to-target lower bound from the child.
/// Fast (tens of microseconds); uses a per-thread cache for the target.
pub fn children_bounds(fen: &str, target_fen: &str, opts: &MatchOptions) -> Result<Vec<ChildBound>, String> {
    oracle::children_bounds(fen, target_fen, opts)
}

/// Is the target reachable from `fen` within `max_plies` plies (respecting side-to-move parity)?
/// "yes" comes with a shortest path; "no" is proven; "unknown" means `node_limit` was hit.
pub fn feasible_within(
    fen: &str,
    target_fen: &str,
    max_plies: u32,
    opts: &MatchOptions,
    node_limit: u64,
) -> Result<Feasibility, String> {
    oracle::feasible_within(fen, target_fen, max_plies, opts, node_limit)
}

/// Admissible lower bound on plies from start (None = initial position) to target;
/// Ok(None) when the target is proven unreachable.
pub fn lower_bound(start_fen: Option<&str>, target_fen: &str, opts: &MatchOptions) -> Result<Option<u32>, String> {
    oracle::lower_bound(start_fen, target_fen, opts)
}

/// Static reachability check. `start_fen` None = initial position.
pub fn check_reachability(
    start_fen: Option<&str>,
    target_fen: &str,
    opts: &MatchOptions,
) -> Result<Reachability, String> {
    let start = spec::parse_start(start_fen)?;
    let tgt = spec::Target::parse(target_fen, opts)?;
    Ok(reach::analyze(&start, &tgt).reach)
}

/// Search for games from start to target. `progress` is called periodically;
/// return `false` from it to stop early (the report then contains what was found so far).
pub fn solve(
    req: &SolveRequest,
    progress: &mut dyn FnMut(&ProgressInfo) -> bool,
) -> Result<SolveReport, String> {
    search::solve(req, progress)
}
