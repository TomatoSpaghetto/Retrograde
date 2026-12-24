# retro — retrograde chess analysis

Works out how a chess position could have arisen (from the initial position, or from any start
position A), and proves when it can't. Pure Rust on top of `shakmaty`; compiles for
`wasm32-unknown-unknown` (no threads, `web_time::Instant`). About 1.5× slower in WebAssembly than
native.

```rust
retro::check_reachability(start_fen: Option<&str>, target_fen: &str, opts: &MatchOptions) -> Result<Reachability, String>
retro::solve(req: &SolveRequest, progress: &mut dyn FnMut(&ProgressInfo) -> bool) -> Result<SolveReport, String>
```

Oracle functions for engine-guided search (called hundreds of times per game, so they're fast):

```rust
retro::children_bounds(fen: &str, target_fen: &str, opts: &MatchOptions) -> Result<Vec<ChildBound>, String>
retro::feasible_within(fen: &str, target_fen: &str, max_plies: u32, opts: &MatchOptions, node_limit: u64) -> Result<Feasibility, String>
retro::lower_bound(start_fen: Option<&str>, target_fen: &str, opts: &MatchOptions) -> Result<Option<u32>, String>
```

`Err` only for unreadable input (bad FEN, bad square name, illegal start position). An impossible
target is a normal `Ok` report with `status: "impossible"` and readable `reachability.reasons`.

## JSON shapes (serde, snake_case)

### SolveRequest
```json
{
  "start_fen": null,                 // null/"" = initial position (A for A→B)
  "target_fen": "<fen>",
  "mode": "shortest" | "realistic",
  "max_solutions": 5,
  "time_limit_ms": 10000,
  "max_plies": null,                 // optional cap
  "match_opts": {                    // all optional
    "ignore_side_to_move": false,
    "ignore_castling": false,
    "ignore_en_passant": false,
    "any_squares": ["a7", "h3"],     // contents don't matter (pieces drawn there are ignored)
    "pieces_anywhere": false,        // only kings' + pawns' squares and exact material must match
    "bishop_square_colors": false    // with pieces_anywhere: light/dark bishop counts must match too
  }
}
```

### ProgressInfo (argument to the progress callback; return `false` to stop)
```json
{ "phase": "shortest", "nodes": 123456, "elapsed_ms": 812, "current_bound": 16,
  "solutions_found": 2, "new_solutions": [ Solution, ... ] }
```
* Called about every 80 ms, and **immediately** whenever a new verified game is found.
* `new_solutions` holds each game exactly once, as it is found. The live stream can contain more
  candidates than the final report keeps (e.g. a longer heuristic game that is later shortened,
  or realistic candidates that rank below the top `max_solutions`). The final report is the
  authoritative, sorted list.
* Phases: `shortest` (optimal search; `current_bound` = length being proven), `collecting`
  (finding other plans), `counting`, `plans`, `long search` (heuristic search for deep
  positions; `current_bound` = depth), `realistic`.
* Stopping (returning `false`) ends the search promptly; `solve` still returns a full report with
  everything found, and the message says "(stopped early)".

### Solution
```json
{ "uci": ["e2e4", ...], "san": ["e4", ...], "plies": 6, "plan_id": 0,
  "score": 87.5, "final_fen": "<fen reached>" }
```
* `plan_id`: games that are move-order permutations of the same set of moves would share an id;
  returned games are always distinct plans.
* `score`: built-in plausibility 0–100 (higher = more natural; wasted tempi count against it).
  Not a Stockfish grade.
* `final_fen`: the exact position reached (useful with wildcard targets).

### SolveReport
```json
{
  "status": "solved" | "impossible" | "not_found",
  "reachability": { "possible": true, "reasons": [], "notes": ["..."], "lower_bound_plies": 10 },
  "solutions": [ Solution, ... ],     // shortest mode: shortest first; realistic: best score first
  "shortest_plies": 16,
  "proven_shortest": true,            // no shorter game exists
  "shortest_game_count": 371280,      // exact number of ALL games of that length (null = too many to count in time)
  "plan_count": 3,                    // distinct plans among them (null = not counted)
  "proven_lower_bound": 16,           // no game shorter than this exists
  "nodes": 7877070, "elapsed_ms": 8706,
  "method": "exact" | "beam" | "beam+exact",
  "message": "Shortest possible: 16 plies (about 8 moves each side). There are exactly 371280 games of that length, made of 3 different plan(s) ..."
}
```

### Oracle JSON
```json
ChildBound  { "uci": "e2e4", "san": "e4", "lower_bound": 21, "reaches_target": false }   // lower_bound null = proven impossible from that child
Feasibility { "verdict": "yes" | "no" | "unknown", "line": ["e2e4", ...], "plies": 24, "nodes": 77099 }
```
* `children_bounds`: every legal move of `fen`, with an admissible plies-to-target bound from the
  child (0 when the child is the target).
* `feasible_within`: "yes" = a path of at most `max_plies` plies exists (side-to-move parity
  respected); `line` is a shortest one. "no" = proven none. "unknown" = `node_limit` hit.
* `lower_bound`: `Ok(None)` = target proven unreachable.
* A per-thread cache keyed by (target FEN, match options) keeps the parsed target, up to 6
  heuristic tables (keyed by permanent-obstacle set) and a 16 MB dead-end table across calls.
  Dead ends are facts about (position, plies left) for that target, so bounds get tighter as the
  oracle is used (e.g. the Najdorf bound goes from 22 to the true 24). Changing the target clears it.
* Timings on a 24-ply Najdorf target, walking the game ply by ply (native / WebAssembly in Node):
  `children_bounds` median 0.03 / 0.08 ms (max 0.1 / 4 ms); `feasible_within(child, remaining,
  200k nodes)` median 0.35 / 0.4 ms, max ~0.3 s / 0.1 s, always "yes"; the full proof from the
  initial position ≈ 0.1 s (warm) / 0.7 s (cold WebAssembly).

## Algorithm

1. **Static analysis** (`reach.rs`): kings, back-rank pawns, material that can only shrink,
   promotion accounting (extra pieces by type and bishop square colour vs missing pawns), castling
   rights that can't be regained, impossible checks (via shakmaty), minimum pawn captures from a
   pawn-structure assignment vs pieces the opponent has lost, permanent obstacles (pawns that
   never moved and can't have been replaced, king/rooks that keep castling rights, pieces boxed in
   by those) and boxed-in pieces that disappeared (must have been captured on their square — and
   something must be able to get there).
2. **Lower bound** (`heur.rs`): per colour, a Hungarian assignment of current pieces to target
   pieces (or "anywhere" slots), with BFS move distances that respect the permanent obstacles,
   pawn pushes/double steps/captures, promotion routes, castling (king + rook in one move), lost
   castling rights (king or rook must move twice), and required captures. Combined into plies with
   side-to-move parity. Cached per colour configuration (≈100 ns per evaluation).
3. **Shortest** (`search.rs`): IDA* with a transposition table of proven dead ends `(position,
   plies left)`. When it finishes, the length is proven optimal. Then:
   * alternative plans by **window re-solving**: any two positions inside an optimal game form a
     small optimal sub-problem; all its alternatives are enumerated and spliced back in;
   * an exact **count of every shortest game** by memoised DFS over the shortest-path DAG;
   * the exact **number of plans** by propagating sets of commutative move-key sums, and one
     representative per plan, played in the most natural move order.
4. **Deep positions**: if IDA* can't finish in ~55 % of the time, a beam search (depth-by-depth,
   ranked by lower bound + remaining work) finds valid games, which are then **shortened** by
   optimally re-solving windows and splicing in shorter segments. `proven_shortest` is false and
   `proven_lower_bound` says how far optimality was proven.
5. **Realistic** (`beam.rs`, `plaus.rs`): natural move orders of the shortest plans, plus beam runs
   where each ply costs `1 + λ·badness` (material hung by static exchange, pieces left en prise,
   missed recaptures, piece-square tables, king walks, early queen/rook moves, moving a developed
   piece again, knights on the rim, e3-then-e4, loosening pawn moves), with a taboo on moves already
   used so later runs find other plans. Sorted by score; the UI can re-grade with Stockfish.

Every returned game is replayed from the start (round-tripping through UCI text) and checked
against the target before it is reported.

## Testing

```
cargo test --release                                  # smoke tests, < 1 s after build
cargo run --profile quick --example bench             # full suite, ~40 s (2 cores)
cargo run --profile quick --example bench -- gen      # one group: known|gen|impossible|ab|wild|realistic|oracle|brute
cargo run --profile quick --example one -- "<fen>" 8000 ["<start fen>"]   # one position, JSON out
RETRO_DEBUG=1 ...                                     # phase timings / counters on stderr (native only)
```
`quick` is an optimised profile without LTO so rebuilds take seconds, not a minute.
`brute` cross-checks optimality *and* exact game counts against a breadth-first enumeration of all
898,812 positions up to 5 plies. `wasm-check/` is a throwaway harness that runs the solver under
WebAssembly in Node (`cargo build --release --target wasm32-unknown-unknown` there, then
`wasm-bindgen --target nodejs --out-dir pkg target/wasm32-unknown-unknown/release/retro_wasm_check.wasm && node run.js && node oracle.js`).

## Known limitations

* Optimal proofs are fast up to roughly 20–28 plies when the lower bound is tight; deeper or
  capture-heavy positions fall back to heuristic games (valid, often near-optimal, not proven).
* Counting every shortest game stops being feasible around 16–20 plies with many independent
  moves; the report then says "too many to count".
* A pawn standing on the same square in start and target is treated as never having moved only
  when no other pawn of its colour could have replaced it; other "never moved" deductions are sound.
* Realistic mode's plausibility is a cheap static judgement, not an engine; it ranks candidates,
  Stockfish should grade them.
* Standard chess only (no Chess960 castling).
