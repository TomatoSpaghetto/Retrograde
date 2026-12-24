# Retrograde

A chess web app, written in Rust (compiled to WebAssembly) with a thin HTML/JS front end.

- **Set up a position** from a screenshot (chess.com, lichess, other sites, books), a photo of a real board (beta), a move list / PGN / FEN, or by placing pieces on an editor board.
- **Play on** from that position against Stockfish (8 strength levels) or both sides yourself, with an eval bar, best-move arrow, engine lines and hints.
- **How did we get here?** Works backwards to the starting position: checks whether the position is reachable at all (and says why not), finds the shortest games that reach it (proving they're shortest where it can, and counting *every* shortest game and how many different plans they boil down to), plus realistic games, all graded by Stockfish and sortable by grade.
- **A → B** finds move sequences from one position to another, for example from a middlegame to an endgame you know. B can be matched exactly or by kings, pawns and material only. Your moves are highlighted.

## Layout

```
crates/
  retro/    proof-game solver, reachability checks, A→B search (pure Rust, tested natively)
  vision/   board detection + piece recognition for screenshots and photos (pure Rust)
  web/      wasm-bindgen bindings: legal moves, PGN/FEN parsing, solver and reader entry points
site/
  index.html, css/, js/          the front end (no framework, no bundler)
  js/solver-worker.js            runs the solver in a Web Worker
  js/vision-worker.js            runs the image reader in a Web Worker
  vendor/stockfish/              Stockfish 19 "lite single-threaded" WebAssembly build (GPLv3)
  pkg/                           build output of crates/web (generated)
tests/ui/                        headless-Chrome tests (puppeteer-core)
```

## Put it on GitHub Pages

The repo includes a workflow (`.github/workflows/pages.yml`) that builds the Rust code and deploys the site
on every push to `main`, so you never commit build output.

1. Create a new **public** repository on GitHub (Pages on a free account needs a public repo), e.g. `retrograde`.
2. Push this folder to it, including the `.github` folder:
   ```bash
   git init -b main
   git add -A
   git commit -m "Retrograde"
   git remote add origin https://github.com/<your-username>/retrograde.git
   git push -u origin main
   ```
   (GitHub Desktop works too: *Add local repository* → publish.)
3. On GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Open the **Actions** tab. The first run takes a few minutes (later ones are faster thanks to the cache).
   If it ran before step 3 and failed at deploy, press **Re-run all jobs**.
5. The site is at `https://<your-username>.github.io/retrograde/`.

## Build and run locally

Needs Rust with the `wasm32-unknown-unknown` target, `wasm-bindgen-cli` matching the crate version (0.2.130), and optionally `wasm-opt` (binaryen).

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130
./build.sh                      # full build into site/pkg
./fetch-stockfish.sh            # optional: local copy of Stockfish (otherwise it loads from a CDN)
cd site && python3 -m http.server 8765
# open http://localhost:8765
```

`./build.sh --lite` builds only the chess helpers (fast, for UI work). `./package.sh` zips the source.

### How Stockfish is loaded

- After `fetch-stockfish.sh` (the Pages workflow runs it), the app runs the official npm files from
  `site/vendor/stockfish/`; the script also sets `LOCAL_STOCKFISH = true` in `site/js/config.js`.
- Without them it loads the official `stockfish@19.0.1` lite WebAssembly from the
  `stockfish-19-lite-wasm` package on jsDelivr (the same bytes, base64-encoded in a script), checks its
  SHA-256 against the official build before running it, and loads the engine script from unpkg.

## How the backwards search works

1. **Reachability check** (`retro::check_reachability`): static rules (piece counts, promotions, pawn
   structure and the captures it needs, castling rights, impossible checks, trapped pieces) with plain-English reasons.
2. **Shortest games** (`retro::solve`, mode `shortest`): IDA* with an admissible piece-assignment lower bound.
   Proves the minimum where it can and counts every shortest game exactly, plus how many distinct plans they
   reduce to. Deep or capture-heavy positions fall back to a beam search that still finds a valid game.
3. **Realistic games** (mode `realistic`): natural move orders and plausibility-weighted beam runs.
4. **Stockfish-guided games** (`site/js/guide.js`): a beam search over whole games where Stockfish ranks the
   moves and the Rust oracle (`retro::children_bounds`, `retro::feasible_within`) vetoes any move after which
   the target can't be reached in time. Lines are scored by their total accuracy loss, so move orders that
   walk into forced concessions get dropped. These are usually the highest-graded games.
5. **Grading** (`site/js/grader.js`): Stockfish evaluates every position; move accuracy uses lichess's formula.

Tests:

```bash
(cd crates/retro && cargo test --release)          # solver
(cd crates/vision && cargo test --release)         # image reader
(cd crates/web && cargo test --release --no-default-features)
(cd tests/ui && npm install && node smoke.mjs)     # browser run-through (server must be running)
```

## Licences

Stockfish.js is GPLv3 (see `site/vendor/stockfish/LICENSE.txt`). Piece artwork is the "cburnett" set by Colin M.L. Burnett (via lichess). shakmaty is GPLv3. The rest of this project can be treated as GPLv3 to match.
