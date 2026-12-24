# vision — read a chess position from a screenshot or photo

Pure Rust, no runtime dependencies beyond `serde`/`serde_json`, compiles for
`wasm32-unknown-unknown`. The piece classifier (197 KB) is embedded with `include_bytes!`.

## API

```rust
pub fn detect_board(img: &RgbaImage) -> Option<(Quad, f32)>            // outline + confidence 0..1
pub fn read_board(img: &RgbaImage, opts: &ReadOptions) -> Result<ReadResult, String>
pub fn learn(img, quad, white_at_bottom, placement, source, prev: Option<Learned>) -> Result<Learned, String>
```

* `RgbaImage { width, height, data }` — canvas `ImageData` bytes (RGBA, row-major).
* `Quad { corners: [[x,y]; 4] }` — TL, TR, BR, BL **as displayed in the image** (not chess
  coordinates). Screenshots: omit it and the board is auto-detected. Photos: the user clicks the
  four corners.
* `ReadOptions { source: "screenshot" | "photo", quad?, white_at_bottom?, learned? }`.
  Pass `white_at_bottom` when the user flips the board to force orientation.
* `learn(...)` takes the image, the outline, the orientation and the **corrected** FEN placement
  and returns updated `Learned` data. Store it (e.g. localStorage) and pass it back in
  `ReadOptions.learned`; later screenshots from the same site/piece set read better. The store is
  bounded (≤ 6 prototypes per label per source, ~25–40 KB of JSON when full). Errors (bad FEN,
  degenerate outline) are returned as `Err(String)`; nothing panics on odd input.

### JSON shapes (serde, snake_case)

`ReadResult`:
```json
{
  "placement": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR",
  "squares": [ { "square": "a8", "piece": "r", "confidence": 0.99,
                 "alternatives": [ { "piece": "q", "p": 0.004 } ] }, "... 64 entries, a8..h8, a7..h1 (FEN order)" ],
  "quad": { "corners": [[x,y],[x,y],[x,y],[x,y]] },
  "white_at_bottom": true,
  "orientation_confidence": 0.97,
  "side_to_move_hint": "b",
  "last_move_squares": ["e2", "e4"],
  "warnings": ["Not sure which side is at the bottom; flip the board if needed."]
}
```
* `piece` is a FEN letter or `null` (empty). `alternatives` (added field) lists up to two
  next-most-likely readings — handy for a click-to-cycle correction UI.
* `side_to_move_hint` comes from the last-move highlight (the side that did **not** just move)
  or a check glow around a king; `null` when there is no clear evidence.
* `last_move_squares` is `[from, to]` when a highlighted pair is found (order known when exactly
  one of the two squares is occupied; otherwise both squares in no particular order).
* `warnings` are short, user-facing sentences (low confidence, missing king, photo beta, unsure
  orientation, unsure outline).
* Photo mode always adds a beta warning and caps piece-type confidence at 0.6.

`Learned`: `{ "version": 1, "data": { "dim": 192, "protos": [ { "src": "screenshot", "label": "N", "v": "<base64 int8>", "s": 0.0123, "n": 3 } ] } }`
— treat as opaque.

## How it works

1. **Board detection** (`detect.rs`). Internal grid lines are columns/rows where the gradient
   flips sign every square, so each column scores `min(Σ positive dx, Σ negative dx)` (prefix sums
   make band-restricted profiles O(length)). Lattices of 7 equally spaced lines are hypothesised
   from pairs of profile peaks, over full/half/quarter bands and a 1×/2×/4× pyramid (hatching and
   wood grain average out at coarse levels). Candidates are scored by a checkerboard test (the 64
   squares must alternate between two tones), a grid-line sharpness test (strong lines on the
   lattice, weak half a square away, measured at the level where squares are 10–25 px), and
   square-forced / fixed-period variants, then polished sub-pixel.
2. **Squares** (`img.rs`, `features.rs`). Each square is resampled through a homography to 32×32
   (supersampled), so screenshots and perspective photos share one path. Features (928-d): HOG
   (fine + coarse), background-relative intensity, foreground mask, silhouette row spans and top
   profile, colour/fill statistics.
3. **Classifier** (`model.rs`). MLP 928→192→13 (empty + 12 pieces), first layer int8, trained
   with scikit-learn on synthetic boards (`tools/train.py`).
4. **Per-image logic** (`read.rs`). Learned-prototype blend, look-alike consistency, no pawns on
   the back ranks, exactly one king per side, ≤ 8 pawns per side. Orientation: rank-prior
   log-likelihoods for pawns/kings/pieces, overridden by **coordinate labels** when present
   (corner ink down an edge column correlated with the ink pattern of digits 8…1 — "8" is the
   heaviest glyph, "1" and "7" the lightest). Highlights: a pair of squares explained by one
   translucent overlay `ring = (1−a)·bg + a·C` (same `a`, `C`) gives the last move; a red shift
   around a king gives check.

## Accuracy (synthetic test suites, 300 screenshots each unless noted)

Suites are fake screenshots: UI panels, text, player bars, eval bars, arrows, move dots,
last-move/check highlights, inside/outside coordinates in 6 fonts, both orientations, rescaling,
blur, JPEG q40–93, boards 160–1150 px. 20–25% of positions are random placements (no pawn
structure to orient by); the rest come from games.

| suite | detect | per square: end-to-end / true outline+orientation | exact board: end-to-end / true outline+orientation | orientation (game positions) | side-to-move hint |
|---|---|---|---|---|---|
| unseen piece sets (8 held out; model trained without them) | 97.3% | 95.0% / **98.82%** | 62% / 66% | 98.8% | 87%, 0 false |
| … after learning from one corrected screenshot per set | | – / **99.24%** | – / 77% | | |
| all sets (shipped model, fresh suite) | 99.7% | 95.8% / **99.94%** (seen-set suite) | 83% / 97% | 95.8% | 88%, 0 false |
| book diagrams (120: white + hatched/grey/dotted squares) | 94.2% | 92.5% / 99.80% | 67% / 91% | 92.2% | n/a (1 false) |
| synthetic photos (80, warped 2D boards; corners given) | n/a | 96.8% / 100% | 91% / 100% | 95.5% | n/a |

Occupancy and piece colour are ≥ 99.8% on every suite once the outline and orientation are
right; residual errors on unseen sets are piece *types* in unusual sets (bishop↔pawn,
king↔queen). End-to-end numbers are dominated by orientation on random placements (≈ 60%:
only positions with readable coordinate labels can be oriented) and by the few detection misses.

Speed: ~170 ms per 1129×844 screenshot in WebAssembly under Node (≈ 250 ms on the first call,
which parses the model); ~60 ms native. Model 197 KB; benchmark `.wasm` with model 460 KB.

## Limitations

* **Real photos are beta.** Only perspective-warped *2D* boards were testable here. Expect
  occupancy and colour to be decent and 3D piece types to need fixing; learned prototypes help
  on later photos of the same set. Corners must be clicked.
* chess.com's own piece sets weren't available; held-out lila sets stand in for unseen sets.
* Orientation without pawns or readable labels (e.g. sparse puzzles, coordinates outside the
  board) is a guess, flagged by `orientation_confidence` and a warning.
* Partly visible boards, rotated screenshots, and multiple boards in one image are not handled
  (the strongest board wins).

## Test loop

Data is generated once and reused; every step prints timing.

```sh
tools/render_pieces.sh                     # ~8 s: 44 lila sets → testdata/pieces/*.png
python3 tools/gen.py --suite screens --sets heldout --n 300 --seed 22 --name screens_heldout   # ~20 s
# (also: --suite train --augment, --suite book, --suite photo; --sets seen|heldout|all|a,b,c)
cargo run --release --example eval -- testdata/screens_heldout            # end to end, ~30 s
cargo run --release --example eval -- testdata/screens_heldout --gt-quad --gt-orient   # classifier only
cargo run --release --example eval -- testdata/screens_heldout --gt-quad --gt-orient --learn
cargo run --release --example detect_dbg -- testdata/book                 # list detection misses
cargo test --release                                                      # robustness, < 1 s

# retrain (~3 min): features are computed by the Rust code itself, so train/inference can't drift
cargo run --release --example extract -- testdata/train_seen /tmp/train.bin --jitter 0.04
python3 tools/train.py --train /tmp/train.bin --test /tmp/heldout.bin --hidden 192 --alpha 1e-3 --out model/model.bin

# WebAssembly timing
cargo build --release --target wasm32-unknown-unknown --example wasm_bench
node tools/wasm_bench.mjs target/wasm32-unknown-unknown/release/examples/wasm_bench.wasm <raw-rgba> <w> <h>
```

Excluded piece sets (not ordinary pieces): disguised, shapes, letter, mono, anarcandy, horsey,
kiwen-suwi, firi, shahi-ivory-brown. Held-out sets: staunty, tatiana, companion, kosal,
riohacha, fresca, mpchess, celtic. The shipped model is trained on all 35 remaining sets.
