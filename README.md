# Retrograde

A chess web app, written in Rust (compiled to WebAssembly) with a thin HTML/JS front end.

- **Set up a position** from a screenshot (chess.com, lichess, other sites, books), a photo of a real board (beta), a move list / PGN / FEN (moves can be run together without spaces, as some sites copy them: `1.e4c52.Nf3e6`), by placing pieces on an editor board, or by **importing a game**: paste a chess.com or lichess game link (or a lichess study), or type a chess.com username to pick one of their recent games.
- **Play on** from that position against Stockfish 19 (beginner levels, Elo 1400 to 3000, or full strength with the thinking time you choose), against **Maia**, a human-like bot that plays the moves lichess players rated 1100 to 1900 really play, or both sides yourself, with an eval bar, best-move arrow, up to five engine lines searched as deep as you like, hints, and lichess's cloud analysis and endgame tablebases. **Coach me** stops a move that throws away a lot before it's played (and says why, so you can take it back), and **Show threats** says what the opponent would do if it were their move again. Above the moves, the name of the opening (and variation) you're in updates with every move, and a checkmate is named by its pattern.
- **Engine settings** (the Stockfish button at the top): the lite or the full NNUE network, threads, hash, analysis depth, and how deeply games are graded and searched.
- **Review** a game (imported, pasted or played here): Stockfish grades every move the way lichess does, with each
  side's accuracy, an evaluation graph, the better move and line for every slip, moves that were the only good
  one, book moves, where the game turned, accuracy by opening / middlegame / endgame and, from the PGN's clocks,
  the time each move took. Every slip says in words what went wrong (it hangs a piece, allows a fork or mate,
  loses material a few moves later, misses a win, ignores the opponent's threat), and "Show threats" draws the
  threat in any position. "Find a better move" lets you retry any slip, your mistakes can be kept as puzzles, and
  positions where you were winning (or holding) but didn't finish the job are kept for Train.
  As you step through the moves, the review names the opening and variation reached, the way chess.com's analysis
  does (`B43 · Sicilian Defense: Kan Variation, Knight Variation`, with "out of the named lines since …" once
  the game leaves them); the summary gives the deepest one the game reached. Positions are matched, not move
  orders, so a transposition gets its proper name. Checkmates are named by pattern, both the one that ended the
  game ("Black won with a smothered mate (7… Nf3#)") and the ones in the explanations ("This allows Anastasia's
  mate in 2: …"), with a link to practise that pattern.
- **Puzzles** from lichess's full database of 6 million (read on demand, nothing stored in this site): rated
  puzzles at your own puzzle rating (Glicko-2, kept in the browser), 24 themes, Rush against the clock, and
  **My mistakes**: positions from your reviewed games, brought back by spaced repetition, **Streak** (puzzles get
  harder until the first miss) and **Cycles** (the Woodpecker method: one set of 50, 100 or 200 puzzles solved
  again and again, faster each cycle). A move that isn't the solution but wins just as well is accepted without
  penalty. Themes include 19 named mating patterns, and a solved puzzle that ends in mate says which one it was.
- **Train**: a short plan for today (due mistakes, rated puzzles, your weakest theme, an endgame, a game to
  review) with a daily streak, and:
  * **Drills**: *blunder check* (two normal-looking moves, one loses), *what's the threat?*, *find the mistake*
    in a game's last moves, *rank the moves* best to worst, *blindfold tactics* (the last moves in words, the
    answer typed), *guess the move* through a master game, *board vision* (find, name and knight-route squares
    against the clock) and *retro puzzles* (a new proof game each day: reach a position from the start in
    exactly so many moves).
  * **Endgames**: eleven essential ones played against lichess's endgame tablebase, which defends perfectly and
    tells you the moment a win or a draw slips (with the moves that kept it).
  * **Tactics and mating patterns**: twelve, each a short explanation and ten puzzles of that theme.
  * **From your games**: *convert the win* and *hold the draw*, played on against Stockfish from your reviewed
    games' turning points.
  * **Openings**: your repertoire from your chess.com games (what you play, how it scores, how often masters play
    it, where you leave theory) and drills of your lines, the masters' main lines, or (signed in to lichess) what
    players at your rating play.
- **Progress**: your chess.com rating over time, results by time control, how each opening scores for you, where
  you leave opening theory, when you play best (time of day, weekday, after a loss), your mistakes by kind with a
  link to practise each, time losses and chess.com's accuracy, plus your puzzle rating and the games reviewed
  here. Signed in to lichess, your weakest lichess puzzle themes too.
- **How did we get here?** Works backwards to the starting position: checks whether the position is reachable at all (and says why not), finds the shortest games that reach it (proving they're shortest where it can, and counting *every* shortest game and how many different plans they boil down to), plus realistic games and master games, all graded by Stockfish and sortable by grade. Signed in to lichess, rated lichess games between players rated 2200+ that reached the position are searched too.
- **A → B** finds move sequences from one position to another, for example from a middlegame to an endgame you know. B can be matched exactly or by kings, pawns and material only. Your moves are highlighted.

## Layout

```
crates/
  retro/    proof-game solver, reachability checks, A→B search (pure Rust, tested natively)
  vision/   board detection + piece recognition for screenshots and photos (pure Rust)
  web/      wasm-bindgen bindings: legal moves, PGN/FEN parsing, solver and reader entry points
site/
  index.html, css/, js/          the front end (no framework, no bundler)
  js/engine.js                   Stockfish in Web Workers: builds, threads, UCI, strength levels
  js/settings.js                 engine settings, kept in the browser
  js/cloud.js                    lichess cloud evaluations and endgame tablebases
  js/imports.js                  games from chess.com and lichess links and usernames
  js/review.js                   game review (grading, graphs, retry, reasons, threats, mistakes to puzzles)
  js/motifs.js                   why a move was a mistake, in words (hangs, fork, mate, material, threat)
  js/threats.js                  what the opponent threatens (a null-move search)
  js/chess-util.js               small board helpers shared by the two above
  js/puzzles.js                  puzzle sources (lichess API, Hugging Face), puzzle rating, spaced repetition
  js/trainer.js                  the Puzzles tab (rated, themes, my mistakes, rush, streak, cycles)
  js/judge.js                    checks whether a move that isn't the answer is about as good
  js/lessons.js                  the Train tab: today's plan, endgames against the tablebase, pattern lessons
  js/plan.js                     the daily streak and what was done each day
  js/drills.js                   the eight drills
  js/convert.js                  convert the win / hold the draw from reviewed games
  js/openings.js                 the opening trainer
  js/maia.js, js/maia-tables.js  the Maia networks: download, decoding and a forward pass in plain JS
  js/lichess.js                  signing in with lichess, its opening explorer and puzzle dashboard
  js/progress.js                 the Progress tab (chess.com history, charts)
  coi-serviceworker.js           cross-origin isolation for multi-threaded Stockfish (js/coi-config.js turns it on)
  js/guide.js                    the Stockfish-guided search for well-played games
  js/grader.js, js/accuracy.js   grading, with lichess's accuracy maths
  js/explorer.js                 lichess masters database lookups
  js/book.js, book/masters.json  the opening book (built by tools/build-book.mjs)
  js/opening-names.js, book/openings.json  opening names by position (built by tools/build-openings.mjs)
  js/mates.js                    names a checkmate by its pattern
  js/solver-worker.js            runs the solver in a Web Worker
  js/vision-worker.js            runs the image reader in a Web Worker
  vendor/stockfish/              Stockfish 19 WebAssembly builds, lite and full, single- and multi-threaded (GPLv3)
  pkg/                           build output of crates/web (generated)
tests/ui/                        headless-Chrome tests (puppeteer-core)
tests/search/                    search-quality benchmarks on real games, run under Node
tools/build-book.mjs             builds the opening book from PGN files
tools/build-openings.mjs         builds the opening names from lichess's chess-openings lists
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
   The site comes to about 210 MB, nearly all of it the full Stockfish builds (Pages allows 1 GB; each visitor
   who picks the full network downloads 95 MB once, and Pages has a soft limit of 100 GB of traffic a month).
   For a small site, change `bash fetch-stockfish.sh` to `bash fetch-stockfish.sh --lite-only` in the workflow.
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
  `site/vendor/stockfish/`; the script also sets `LOCAL_STOCKFISH = true` in `site/js/config.js`. It fetches
  all four builds of Stockfish 19 (about 200 MB; `--lite-only` fetches just the 3.5 MB of lite builds):
  * **Lite** (1.8 MB): a small network; loads at once and plays far above any human.
  * **Full NNUE** (about 95 MB, 80 MB over the wire): the official network, the strongest Stockfish. The page
    downloads it once (the engine button and the review show the progress), keeps it in the browser's Cache
    Storage (`retrograde-stockfish-net`; the HTTP cache often won't hold a file this big), and hands the same
    copy to every engine that needs it. On an isolated page every full-network engine uses the multi-threaded
    build, even with one thread, so only one of the two 95 MB files is ever fetched. Each running engine needs
    about 200 MB.
  * Each comes **single-** and **multi-threaded**. Browsers only run the multi-threaded ones on a
    *cross-origin isolated* page. GitHub Pages can't send the headers that make a page isolated, so the
    engine settings offer "Allow multi-threading on this site": that registers `coi-serviceworker.js`, a
    small service worker that adds the headers (the page reloads once). Untick it to remove the worker.
    Hosts that send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`
    themselves need nothing.
- Without them it loads the official `stockfish@19.0.1` lite WebAssembly from the
  `stockfish-19-lite-wasm` package on jsDelivr (the same bytes, base64-encoded in a script), checks its
  SHA-256 against the official build before running it, and loads the engine script from unpkg. Only the lite
  single-threaded build is available that way.

### Importing games

`site/js/imports.js` uses the sites' public APIs, which any page may call without an account:

- **chess.com**: a game is looked up in its player's monthly archive (`api.chess.com/pub/player/<name>/games/<yyyy>/<mm>`),
  so the link must say whose game it is. Links copied from chess.com usually carry `?username=`; when one doesn't,
  the page asks for either player's username. A username alone lists that player's recent games. The archive also
  has chess.com's own accuracy figures for reviewed games, shown beside Retrograde's grade.
- **lichess**: game links (`lichess.org/<id>`, with `#<ply>` picking that position), and studies or single chapters
  (`lichess.org/study/<id>[/<chapter>]`). lichess no longer lists a player's games without signing in.
- Pasting a link anywhere on the Set up tab imports it. Where the page can't reach other sites (some sandboxed
  previews do that), the import says so; paste the game's PGN instead (both sites offer it under Share / Export).

### Puzzles without a copy of the database

The puzzles are lichess's open database (CC0, updated monthly), and the site reads them where lichess publishes
them, a few dozen at a time:

- **lichess's puzzle API** (`lichess.org/api/puzzle/batch/<theme>?nb=50&difficulty=…`): any theme, or `mix` for
  all, at five difficulties. Without signing in the difficulties sit around fixed ratings (about 830, 1040, 1460,
  1890 and 1950), and the app keeps the puzzles nearest your rating.
- **The official `Lichess/chess-puzzles` dataset on Hugging Face**, through its datasets API (`/rows` pages at
  random offsets, `/search` by theme): used when lichess has nothing near your rating, or doesn't answer.
  Its `/filter` endpoint would pick exact rating ranges, but it was too unreliable to depend on (it sometimes
  hangs for minutes), so it isn't used.

Puzzles you've seen, your puzzle rating, your saved mistakes, streaks and lesson results stay in the browser's
localStorage. Where the page can't reach other sites, Puzzles, Train and Progress say they can't reach their
sources; Review works without the network.

### Maia, the human-like bot

[Maia](https://maiachess.com) (CSSLab, University of Toronto) is a set of neural networks, one per rating from
1100 to 1900, each trained on lichess games of players at that rating to predict the move a person would play,
not the best one. `site/js/maia.js` downloads the chosen network (about 1.3 MB, from the project's GitHub
repository through jsDelivr, with raw.githubusercontent.com as a fallback), decompresses and decodes it in the
browser, and runs it in plain JavaScript (6 residual blocks of 64 filters with squeeze-excitation, about 70 ms
a move). The bot samples among the moves the network likes most, so it doesn't play the same game twice.

### Signing in with lichess (optional)

The Progress tab (and the note under How did we get here?) has *Sign in with lichess*. It uses lichess's OAuth
with PKCE, so there is no app to register and no secret: the browser goes to lichess, you approve, and lichess
sends it back with a code the page exchanges for a token, kept in this browser's localStorage. *Sign out* revokes
the token at lichess. The token asks only to read your puzzle activity and is used for lichess's opening explorer
of rated lichess games (which needs a signed-in user), the dashboard of your weakest puzzle themes, and the
opening trainer's "what players at your rating play".

### Engine settings

| Setting | What it does |
| --- | --- |
| Network | Lite or Full NNUE, for analysis and play. A full network that fails to load (memory) falls back to lite. |
| Threads | 1 up to the device's cores, for analysis and play (multi-threaded builds, isolated page). |
| Hash | 16 MB to 1 GB, for analysis and play. |
| Depth | Live analysis depth in Play: 16 to 45, or no limit (keeps searching until the position changes). |
| Engine lines | 1 to 5 principal variations. |
| Lichess cloud and tablebases | Shows lichess's stored analysis of the position (often 40 to 70 deep) and, with 7 pieces or fewer, the tablebase verdict with mate distances. The eval bar and arrow follow whichever is deepest. |
| Grading and searching | Fast (10,000 nodes per position), Standard (20,000, the default), Strong (60,000) or Deep (200,000): deeper grades are steadier, but the search covers fewer positions in the same time. |
| Network for searching | Lite (faster, so more positions) or Full NNUE (more accurate grades). |
| Engines in parallel | How many single-threaded engines the searches run at once (automatic: one per spare core, 2 to 4). |

The bot's strength slider has beginner levels (Stockfish's skill levels at shallow depths), Elo 1400 to 3000
(Stockfish's own UCI_Elo limiter) and full strength; the thinking time applies from 1400 up.

## How the backwards search works

1. **Reachability check** (`retro::check_reachability`): static rules (piece counts, promotions, pawn
   structure and the captures it needs, castling rights, impossible checks, trapped pieces) with plain-English reasons.
2. **Shortest games** (`retro::solve`, mode `shortest`): IDA* with an admissible piece-assignment lower bound.
   Proves the minimum where it can and counts every shortest game exactly, plus how many distinct plans they
   reduce to. Deep or capture-heavy positions fall back to a beam search that still finds a valid game.
3. **Realistic games** (mode `realistic`): natural move orders and plausibility-weighted beam runs.
4. **Master games** (`site/js/explorer.js`): the lichess masters database is asked for over-the-board games
   that reached the position (any move number), and the ones it returns are replayed and listed. Needs network
   access to `explorer.lichess.org`; it is skipped quietly when that isn't available.
5. **Stockfish-guided games** (`site/js/guide.js`), for the whole search time, alongside the solver at first (it
   takes the solver's games as seeds as they arrive). The search time box takes `45`, `45s`, `2 min`, `1h 30m`
   or `2:30`, up to 12 hours:
   * *Opening book* (`site/book/masters.json`, read by `site/js/book.js`): how often each move was played in each
     position of the first 30 plies of 153,446 games between players rated 2600+ (rozim/ChessData's mega2600
     collection). Before the passes, a beam over the book finds the lines of master moves that keep the target
     reachable on schedule (the deepest first, with the least work left for the solver); a book line that
     reaches the target is a game in its own right. Every other pass starts from one of these lines and keeps
     book moves among its candidates with a small bonus, so the search plays the openings strong players play,
     usually the way such a position really arose. The passes in between follow Stockfish alone, for positions
     that came from a rare opening. Rebuild the book with `node tools/build-book.mjs site/book/masters.json games.pgn ...`.
   * *Beam passes.* Lines grow a ply at a time. The solver (`retro_children`) lists the moves after which the
     target can still be reached; Stockfish ranks them (a MultiPV search restricted to those moves). The best
     are evaluated exactly, and lines are kept by their lichess move-accuracy cost, how far they are behind a
     schedule set by the shortest known game (real master games are within a few plies of the shortest way to
     reach their own positions), and how far their evaluation is from the target's. Every kept line is checked
     for a completion by the solver's fast beam search (`retro_complete`) or, near the end, its exact proof
     (`retro_feasible`); one line always keeps a completion, so a pass always ends with a game.
   * *Completion graphs.* Within 8 plies of a pass's last ply, lines play only moves of complete games: the
     solver lists every game from the line's position that reaches the target in the plies left
     (`retro_graph`, an exhaustive search with its lower bound and dead-end table), so the last stretch,
     where the target's exchanges and last piece moves have to fall into place, is searched for its
     best-played finish instead of being forced.
   * *Merge.* Every exactly evaluated move goes into a graph of positions; the path to the target with the
     best average move cost can combine the best parts of different games.
   * *Repair.* The best games are searched again from before their first weak move, and window by window
     around each weak move.
   * Games longer than 1.3× the shortest known one plus 6 plies are dropped: accuracy alone doesn't mind pieces
     shuffling back and forth, but such games don't read like the way the position arose.
6. **Grading** (`site/js/grader.js`, `site/js/accuracy.js`): lichess's own maths, ported from lila and
   scalachess: win percent with the ±1000 cp ceiling, move accuracy, each side's game accuracy (a volatility-
   weighted mean averaged with a harmonic mean) and lichess's inaccuracy/mistake/blunder rules, mates included.
   Every position is evaluated once (`site/js/evals.js`, 20,000 nodes by default; the grading setting changes
   it) and shared by the search and the grader.
   Grades are computed with a lighter Stockfish search than lichess's server analysis, so expect them to be a
   few points away from lichess's numbers for the same game.

The solver can also take moves back (`retro::predecessors`, `retro_unmoves`: every position one ply earlier,
with captures undone and the piece put back, castling, promotions and en passant undone, each checked by
playing the move forwards). The guided search has an experimental use for it, *tails* (exchanges that could
have ended the game, found backwards), off by default because in tests the positions before them were often
unnatural.

Tests:

```bash
(cd crates/retro && cargo test --release)          # solver
(cd crates/vision && cargo test --release)         # image reader
(cd crates/web && cargo test --release --no-default-features)
(cd tests/ui && npm install)
(cd tests/ui && node serve.mjs --local &)          # serves site/ with the local Stockfish (--isolate: COOP/COEP)
(cd tests/ui && node smoke.mjs)                    # browser run-through
(cd tests/ui && node engine.mjs)                   # engine builds, threads, the service worker, cloud analysis
(cd tests/ui && node imports.mjs <user> <game id>) # importing from chess.com and lichess
(cd tests/ui && node training.mjs)                 # review, puzzles, lessons, progress
(cd tests/ui && node training2.mjs)                # coach, threats, Maia, reasons, drills, streak, cycles, openings, lichess sign-in
(cd tests/ui && node names.mjs)                    # checkmate patterns and opening names, no browser (0.2 s)
(cd tests/ui && node run-all.mjs)                  # all of the above, three at a time, failures rerun on their own
(cd tests/search && node bench.mjs --time 60)      # search quality on world-championship and TCEC positions
```

`tests/search` runs the site's own search modules under Node (Stockfish as a child process), so search changes
can be measured without a browser: `bench.mjs` runs the app's whole pipeline and compares each game found with
the real game that reached the same position (`--only 2@20,7@30` for some positions, `--set key=value` for
search settings, `--hint` to give the search the real game's length as a FEN's move number does); the solver's
games are cached in `tests/search/out/solver-cache.json`, so a re-run spends its time on the guided search.
`passes.mjs` compares settings.

### Tests of the training tabs

`tests/ui/training.mjs` runs four browsers at once, each with its own storage: a chess.com import reviewed (with
a better move found and a mistake kept and solved as a puzzle), rated, themed and Rush puzzles (a miss
included), lessons (a slip, a take-back, a win, a draw held, a pattern lesson's puzzles), and Progress for a
chess.com player. `node training.mjs [username] [game id] [review|puzzles|lessons|progress …]`; about 35 seconds.
`training2.mjs` does the same for the newer features, seven browsers at once: coach mode warning before Nxe5 and
taking it back, threats, Maia answering 1.e4, a blunder explained in words, all eight drills, Streak and a
Woodpecker set of 50, a convert-the-win position, the opening trainer, and the lichess sign-in round trip
against a stand-in lichess (no account needed). Puppeteer's request interception stalls Web Workers now and
then, so the tests intercept chess.com only before an engine starts.

`run-all.mjs` runs every suite, three at a time by default (`--jobs N`), and reruns a failed suite's failed
steps on their own afterwards, which tells a real failure from one caused by several engines sharing too few
cores. `views.mjs` takes screenshots of views in light or dark mode and at phone width
(`node views.mjs lessons,play:maia,lessons:drill:rank dark-desktop,phone`).

## Licences

Stockfish.js is GPLv3 (see `site/vendor/stockfish/LICENSE.txt`). The Maia networks are GPLv3 (CSSLab,
University of Toronto, github.com/CSSLab/maia-chess); they are downloaded at run time, not stored here.
`site/js/maia-tables.js` (the network's move list and policy map) is generated from Leela Chess Zero's
sources (GPLv3, github.com/LeelaChessZero/lc0). The opening names (`site/book/openings.json`) come from lichess-org/chess-openings, CC0. The lichess puzzle database is CC0; lichess's API, opening
explorer and tablebase are used as their terms ask (one request at a time). coi-serviceworker is MIT (Guido
Zuidhof). Piece artwork is the "cburnett" set by Colin M.L. Burnett (via lichess). shakmaty is GPLv3. The rest
of this project can be treated as GPLv3 to match.

### Opening names and checkmate patterns

`site/book/openings.json` holds the 3,865 named lines of [lichess's opening list](https://github.com/lichess-org/chess-openings)
(CC0, ECO codes and names such as "Sicilian Defense: Kan Variation, Knight Variation"), keyed by a hash of the
position each line reaches, so the review and Play can name any position instantly, transpositions included. To rebuild it after lichess updates the list:

```
curl -sO https://raw.githubusercontent.com/lichess-org/chess-openings/master/{a,b,c,d,e}.tsv
node tools/build-openings.mjs site/book/openings.json a.tsv b.tsv c.tsv d.tsv e.tsv
```

`site/js/mates.js` names a checkmate from the final position alone: where the king is, what gives check, what
guards the checking piece, and which escape squares are blocked by the king's own pieces or covered by which
attackers. It knows 30 patterns, from Fool's and Scholar's mate through the classics (back-rank, smothered,
Anastasia's, Arabian, Boden's, dovetail, epaulette, opera, Greco's, Damiano's, Lolli's, ladder and more) to the
basic endgame mates. Checked against lichess's own puzzle tags, one rule per pattern agrees with lichess on
all 200 puzzles tagged with it for 13 of lichess's 19 mate themes, and on 160 to 198 of 200 for five more.
Lichess's epaulette tag is looser than the textbook pattern used here.
