use serde::{Deserialize, Serialize};

mod beam;
mod hungarian;
mod heur;
mod oracle;
pub mod plaus;
mod reach;
pub mod retro;
mod search;
mod spec;
mod tables;
pub mod util;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Shortest,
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
    #[serde(default)]
    pub any_squares: Vec<String>,
    #[serde(default)]
    pub pieces_anywhere: bool,
    #[serde(default)]
    pub bishop_square_colors: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SolveRequest {
    #[serde(default)]
    pub start_fen: Option<String>,
    pub target_fen: String,
    pub mode: Mode,
    pub max_solutions: usize,
    pub time_limit_ms: u64,
    #[serde(default)]
    pub max_plies: Option<u32>,
    #[serde(default)]
    pub match_opts: MatchOptions,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Reachability {
    pub possible: bool,
    pub reasons: Vec<String>,
    pub notes: Vec<String>,
    pub lower_bound_plies: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Solution {
    pub uci: Vec<String>,
    pub san: Vec<String>,
    pub plies: u32,
    pub plan_id: u32,
    pub score: f32,
    #[serde(default)]
    pub final_fen: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Solved,
    Impossible,
    NotFound,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SolveReport {
    pub status: Status,
    pub reachability: Reachability,
    pub solutions: Vec<Solution>,
    pub shortest_plies: Option<u32>,
    pub proven_shortest: bool,
    pub shortest_game_count: Option<u64>,
    pub plan_count: Option<u64>,
    pub nodes: u64,
    pub elapsed_ms: u64,
    pub message: String,
    #[serde(default)]
    pub proven_lower_bound: u32,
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
    #[serde(default)]
    pub new_solutions: Vec<Solution>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChildBound {
    pub uci: String,
    pub san: String,
    pub lower_bound: Option<u32>,
    pub reaches_target: bool,
    pub work: Option<u32>,
    pub white_moves: Option<u32>,
    pub black_moves: Option<u32>,
    pub white_work: Option<u32>,
    pub black_work: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Yes,
    No,
    Unknown,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Feasibility {
    pub verdict: Verdict,
    pub line: Vec<String>,
    pub plies: Option<u32>,
    pub nodes: u64,
}

pub fn children_bounds(fen: &str, target_fen: &str, opts: &MatchOptions) -> Result<Vec<ChildBound>, String> {
    oracle::children_bounds(fen, target_fen, opts)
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
    oracle::complete_within(fen, target_fen, max_plies, opts, width, max_width, time_ms)
}

pub fn position_bounds(fen: &str, target_fen: &str, opts: &MatchOptions) -> Result<ChildBound, String> {
    oracle::position_bounds(fen, target_fen, opts)
}

pub fn feasible_within(
    fen: &str,
    target_fen: &str,
    max_plies: u32,
    opts: &MatchOptions,
    node_limit: u64,
) -> Result<Feasibility, String> {
    oracle::feasible_within(fen, target_fen, max_plies, opts, node_limit)
}

pub use oracle::GraphReport;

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
    oracle::completion_graph(fen, target_fen, min_plies, max_plies, opts, max_positions, node_limit, time_ms)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Predecessor {
    pub fen: String,
    pub uci: String,
    pub san: String,
    pub uncaptured: Option<String>,
}

pub fn predecessors(fen: &str) -> Result<Vec<Predecessor>, String> {
    let pos = spec::parse_start(Some(fen))?;
    Ok(retro::unmoves(&pos)
        .into_iter()
        .map(|u| Predecessor {
            fen: util::fen(&u.pred),
            uci: util::uci(u.mv),
            san: shakmaty::san::SanPlus::from_move(u.pred.clone(), u.mv).to_string(),
            uncaptured: u.uncaptured.map(|r| r.char().to_string()),
        })
        .collect())
}

pub fn lower_bound(start_fen: Option<&str>, target_fen: &str, opts: &MatchOptions) -> Result<Option<u32>, String> {
    oracle::lower_bound(start_fen, target_fen, opts)
}

pub fn check_reachability(
    start_fen: Option<&str>,
    target_fen: &str,
    opts: &MatchOptions,
) -> Result<Reachability, String> {
    let start = spec::parse_start(start_fen)?;
    let tgt = spec::Target::parse(target_fen, opts)?;
    Ok(reach::analyze(&start, &tgt).reach)
}

pub fn solve(
    req: &SolveRequest,
    progress: &mut dyn FnMut(&ProgressInfo) -> bool,
) -> Result<SolveReport, String> {
    search::solve(req, progress)
}
