# Retrograde

A chess web app, written in Rust (compiled to WebAssembly) with a thin HTML/JS front end.

The tab row has **Set up**, then four menus: **Play** (Play the computer, Pass and play, Online), **Games**
(Review, Review many games, My games, Progress), **Train** (today's plan, lessons and drills; Puzzles) and
**Search** (How did we get here?, A → B). The menus open on click, tap or the arrow keys, and close with Escape.

Layout:
- **Desktop:** the header, the board and the controls under it stay on screen, and the side panel scrolls on its
  own, with Review's Report / Move by move switch pinned at its top. My games, Review many games and the
  Training list get a wide panel beside a smaller board, and Progress uses the full width.
- **Phones:** the sections sit in a bar at the bottom, and their menus open above it. The board fills the width
  and is sized so it and its controls fit on screen. In Play, Review (move by move), Puzzles, lessons and Edit
  board, it stays pinned at the top while the rest scrolls (on phones at least 700 px tall). On My games, Review
  many games, Progress and the Training list the board is hidden until you open a game or a mistake, and it
  then slides up as a sheet with a close button (or tap outside it, or press Escape). The bottom bar's real
  height is measured, so the last button on a page always clears it, also with large text.
- **Tablets and phones on their side:** between 700 and 999 px wide the logo and the engine button share the top
  row and the sections fill the row under it, and the board is sized so its buttons stay on screen. A phone held
  sideways (up to 560 px tall) gets one header row and the board beside the panel, clear of the notch.
- **Controls that stay put:** under the board, the status sits on its own line and First, Back, Forward, Last and
  Flip keep the same places on every move. In Review two more buttons there jump to the previous and next key
  move (Shift+← and Shift+→ on a keyboard). Review's buttons for the current move (Retry, Best move, Play from
  here) are always in the same three slots and are greyed out when they don't apply.
- Settings, set up and source options fold into one line once they're done with: Play's opponent, colour and
  strength, Review's game and depth, and A → B's options. **Change** opens them again.
- **Nothing is lost by a mis-tap:** reviewing the same game again keeps the current review on screen, and
  usable, until the new one is ready (Stop keeps the old one). **New game** in Play shows an **Undo** for a few
  seconds.

- **Set up a position** from a screenshot (chess.com, lichess, other sites, books), a photo of a real board (beta), a move list / PGN / FEN (read leniently, see *Pasting moves* below), by placing pieces on an editor board, or by **importing a game**: paste a chess.com or lichess game link (or a lichess study), or type a chess.com username to pick one of their recent games.
- **Play on** from that position against Stockfish 19 (beginner levels, Elo 1400 to 3000, or full strength with the thinking time you choose), against **Maia**, a human-like bot that plays the moves lichess players rated 1100 to 1900 really play, or both sides yourself, with an eval bar, best-move arrow, up to five engine lines searched as deep as you like, hints, and lichess's cloud analysis and endgame tablebases. **Coach me** turns on a coach that works like the review, move by move as you play: while you think it looks at the position and lists what matters (the opponent's threat, a loose piece on either side, "there's a way to win material here", a king that's exposed), with *Which piece?* to mark the piece to move and *Show the best lines* to see Stockfish's three best moves told in words. When you move, it labels the move with the same types as the review (best, great, brilliant, mistake…), says what it does and shows what Stockfish expects next; before a mistake is played it stops you, explains the problem with the opponent's best reply and the better move, and lets you take it back. It also explains each of the opponent's moves, says when one was a slip you can punish, and warns you of what it threatens. Every line it shows can be stepped through on the board. **Show threats** says what the opponent would do if it were their move again. Above the moves, the name of the opening (and variation) you're in updates with every move, and a checkmate is named by its pattern.
- **Pass and play** (Play → Pass and play), two players on one device: every kind of help is switched off so the
  game is fair (eval bar, best-move arrow, engine lines, hints, the coach, threats, opening names, cloud analysis);
  only the dots that show where a piece can go stay. The page shows only what the game needs, and opening it puts
  the board back to the starting position (a game against the computer is kept, and comes back when you return to
  Play the computer). A chess clock (none, or 1 to 60 minutes with or without an increment) starts after
  White's first move and stops at the end of the game; running out of time against a side that can't checkmate is
  a draw. The board can turn to face whoever's move it is, a takeback or a draw needs the other player to agree,
  **Pause** stops the clock, and **Resign** asks which side is resigning. Switching to another kind of game
  mid-game is refused until the game is finished or resigned.
- **Online** (Play → Online, which also starts from the starting position): play someone else who's looking for
  a game, with nothing to sign up for and no rating. Pick a name
  (kept in this browser) and a time control (or *Any*), press **Find an opponent**, and the first player looking
  for the same time control is paired with you and colours are drawn at random. Help is switched off as in pass
  and play. You can ask to take back, offer a draw (the offer stays open until your opponent moves), resign, abort
  before the second move, and ask for a **rematch** with the colours swapped; reloading the page offers to rejoin
  the game. There's no server: see *Online play* below.
- **The look** (in Settings): sixteen piece styles, a colour for your White pieces and one for your Black pieces
  (from the swatches or the app's own colour picker), and twenty-four boards. In an online game you see your own board, your own pieces in your style, and your
  opponent's pieces in the style and colours they chose (this can be turned off). See *Piece styles and boards*.
- **Settings** (the Stockfish button at the top): the look, the lite or the full NNUE network, threads, hash, analysis depth, and how deeply games are graded and searched.
- **Review** a game (from Set up, from Play, or pasted straight into the Review tab): Stockfish labels every move
  with the same move types as chess.com's Game Review: **brilliant**, **great**, **tricky**, **best**,
  **excellent**, **good**, **book**, **inaccuracy**, **mistake**, **miss** and **blunder** (plus *forced* for the
  only legal move), each with its own icon on the board and in the move list. The **report** opens with a one-line
  summary of how the game went, the evaluation graph with the key moves marked, each side's accuracy, a table of
  how many moves of each type each side played (click a number to jump to those moves), and an icon for how each
  side handled the opening, middlegame and endgame. **Move by move** steps through the game with a card for each
  move ("14… e5 is a mistake") that explains it in depth:
  * what the move does: develops, takes space, attacks, forks, pins, skewers, uncovers an attack, blocks a check,
    defends or guards a piece, gets a piece out of danger, makes luft, takes a square from an enemy piece, opens a
    file, creates a passed pawn, loosens the king, or leaves something hanging;
  * why it works or doesn't: for a mistake, the concrete problem (it hangs the knight, allows a fork, gives up d5
    for good and the knight settles there…), how the opponent makes the most of it, and the better move; for a
    great move, what goes wrong after the next best; for a brilliant move, what happens if the sacrifice is taken;
    for a tricky move, the trap and the one good answer; for a book move, what the masters play here and how often;
  * Stockfish's lines, told in words: each line is walked move by move, naming the exchanges ("after 25. Bxf5+
    exf5 26. Qxf5+, White has given a bishop for two pawns"), forks, pins, sacrifices, runs of checks, promotions,
    mates and piece manoeuvres, then what the line comes to in material and evaluation, and what the position
    looks like at its end. Click any move in a line to see it on the board and step through it with the arrow keys;
  * on request, Stockfish's three best moves in the position, each with its line told the same way, and notes on
    the position after the move (loose pieces, king safety, passed pawns, pins, structure).

  *Show the best move*, *Retry* and buttons that jump between key moves sit under the card. Settings choose whose
  key moves to stop at, the board icon, the best-move arrow, and icons on every move or key moves only. Retried
  mistakes you fix raise an "accuracy with your retries" figure, like chess.com's. "Show threats" draws the
  threat in any position. Your mistakes can be kept as puzzles, positions where you were winning (or holding) but didn't
  finish the job are kept for Train, and from the PGN's clocks the review charts the time each move took.
  If you play a new game, or load or paste one, the Review tab switches to it; a review of an older game is marked
  as such, with a button to review the new one.
  As you step through the moves, the review names the opening and variation reached, the way chess.com's analysis
  does (`B43 · Sicilian Defense: Kan Variation, Knight Variation`, with "out of the named lines since …" once
  the game leaves them); the summary gives the deepest one the game reached. Positions are matched, not move
  orders, so a transposition gets its proper name. Checkmates are named by pattern, both the one that ended the
  game ("Black won with a smothered mate (7… Nf3#)") and the ones in the explanations ("This allows Anastasia's
  mate in 2: …"), with a link to practise that pattern.
- **Copy moves**: Play, Set up, Review and the search results each have a button that copies the moves in order
  as plain numbered text (`1. e4 e5 2. Nf3 Nc6`), with the starting FEN on the line before when the game didn't
  start from the usual position.
- **My games** saves every game from a chess.com account in your browser: type the username and press *Save all
  games*. It goes through the account's monthly archives newest first (about 25 requests for two years of games),
  waits and carries on when chess.com asks it to slow down, and can be stopped and resumed, even after closing the
  page; *Update* later fetches only what's new. The games then stay in the browser (in IndexedDB, with the browser
  asked to keep the site's data) until you remove them, and you can:
  * browse them newest or oldest first, filtered by account, speed, result, colour, year, opponent or opening,
    with won/drawn/lost totals for what's shown;
  * pick one to see it on the board and step through it with the arrow keys, then *Review* it, open it in Set up,
    copy its PGN, or open it on chess.com;
  * download them as one **zip** with a PGN file for each game, numbered from the most recent
    (`0001 2026-12-29 White 1065 vs Black 1060 - Won.pgn`: the date, both players with their ratings in that
    game, and how it went for you), each file dated when its game ended, plus all the games in one PGN file;
    or as a single PGN file, newest first; or as a backup file with everything chess.com's archive has (clocks,
    chess.com's accuracy, ratings). Filtered games download on their own too;
  * add games from a PGN file (from any site), a zip of PGN files (such as the one above) or a backup, which
    also restores a library in another browser. Games already saved are skipped.

  Progress can then use **All saved games** instead of the last few months.
- **Review many games** reviews as many of your games as you like and turns the mistakes into a training plan.
  The games come from My games or from files: a zip of PGN files (such as the one My games downloads), PGN files
  from any site or a backup, added with the button or dropped on the page (they're saved in My games too). Pick
  whose games, which ones (all, the newest 100 to 2,000, or one year) and how deep. There's no limit on the number
  of games. Before you start, it times Stockfish on your computer and says how long the review will take (for
  example about three hours for 3,500 games at Fast depth with two copies of Stockfish; more cores mean more
  copies and less time), and while it runs it shows how many games are done and how long is left. It can be
  stopped and carried on later, even after closing the page: each game's review is kept in the browser, so only
  the games not yet reviewed at that depth are done next time, and the plan fills in as games are done. Fast
  depth (50,000 nodes a move) agrees with Quick on 90% of move labels and finds almost the same mistakes; the
  deeper settings mostly sharpen the brilliant and great moves. A copy of Stockfish that stops answering is
  restarted, and a game it keeps failing on is skipped. The page then shows:
  * **Your training plan**: your average accuracy (and your opponents'), blunders, mistakes and misses per game,
    your accuracy month by month, and up to five things to work on, costliest first: the kinds of mistakes you
    make most (pieces left hanging, forks, missed mates and wins, threats ignored, slow moves with no tactic
    behind them), mistakes when short of time, winning positions that slipped away, the opening or the endgame,
    each with a tip and a way to practise it (puzzles of that theme, the positions in My mistakes, convert the
    win, the opening trainer, endgame lessons);
  * where the points go: mistakes by kind, by phase, by time left on the clock and by speed, how each opening
    scores, positions in the opening where you keep making the same mistake, and how often a winning position
    became a win;
  * **Learn from the mistakes**: every mistake, miss and blunder, the ones you've made more than once first and
    then the costliest, each on a small board (your move in red, the better one in green) with why it was a
    mistake and the better move. Filter them by kind, phase, type or time left, show one on the big board, open
    its game in Review at that move (straight away, as the evaluations are kept), or add them to My mistakes to
    practise with spaced repetition.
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

### How moves are labelled

chess.com describes its move types but doesn't publish the exact rules, so these follow its descriptions, using
the expected points (the winning chances from the side to move, the same curve lichess uses) lost by each move:

* **Best** is Stockfish's first choice; **excellent** loses up to 0.02 expected points, **good** up to 0.05,
  an **inaccuracy** up to 0.10, a **mistake** up to 0.20 and a **blunder** more than that (chess.com's bands).
* **Book**: a move from the masters' book, or one that reaches a named opening position, that loses little.
* **Brilliant**: a sound piece sacrifice. After the move, one of your pieces (not a pawn) can be taken and you
  come out behind on the exchange; the move is still among the best (good or better); you aren't worse after it;
  and you weren't already completely winning without it. A piece that was already hanging before a quiet move
  doesn't count: leaving it hanging isn't a sacrifice. Like chess.com, the test is more generous for newer
  players when the game records ratings: under 1200, a sacrifice that is nearly the best move (up to 0.065
  expected points lost) still counts; from 2000 up, the sacrifice must give up at least two points of material,
  and the next best move must not already leave you clearly winning (90% or more).
* **Great**: the best move when the next best is much worse, or when it is the only move that keeps you winning,
  level, or in the game. Obvious moves don't count: taking a piece that was left hanging, a recapture, or one of
  at most three ways out of check.
* **Miss**: the opponent had just slipped and given you a winning position, and your move gives at least half of
  it back, so you're no longer winning. If the move also leaves you well below where you stood before the slip,
  it's a blunder instead.
* **Tricky**: not the best move, but a sacrifice or threat that leaves the opponent only one good answer.

Tested on a public benchmark of 100 chess.com games with a brilliant move (rated 428 to 3097): reviewed at the
Quick depth, the brilliant move was found at the right ply in 79 of them, and 4.6 of every 1,000 other moves were
called brilliant too; at the Standard depth, 79 and 4.2 (before the rating rules: 76 and 5.4 at Quick). Accuracy
is still lichess's formula, which needs no rating.

### Pasting moves

The move reader (Rust) is lenient. It reads numbered or unnumbered moves, one per line or run together without
spaces (`1.e4c52.Nf3e6`), with clock times, evaluations, glyphs, comments, `[%clk]` tags and words such as
"Book" or "Best" mixed in; long algebraic and UCI (`e2-e4`, `Ng1-f3`, `e2e4`), lower-case piece letters, figurines,
other languages' piece letters (German, Dutch, French, Spanish, Italian, Polish, Czech), a missing or extra `x`,
`0-0`, `OO` and `o-o`, and promotions written `e8Q`, `e8=Q` or `e8(Q)`. Move numbers are checked against the moves,
and ignored if they don't fit. A token it can't read is skipped when the moves after it still make sense (it
says what it skipped); otherwise it stops there and keeps everything before.

Some sites draw piece letters as icons, so a copied move list can lose them (`2. f3 c6 3. b5` for
`2. Nf3 Nc6 3. Bb5`). The reader notices, and matches each move to the pieces that could make it, keeping a few
hundred readings alive at once and preferring natural moves (developing, not hanging pieces, matching the `+` and
`#` marks). On 100 real games with every letter removed, 98.3% of the moves came back right; a move with two
possible pieces at the very end of a list can still be guessed wrong, and the review says so.

## Layout

```
crates/
  retro/    proof-game solver, reachability checks, A→B search (pure Rust, tested natively)
  vision/   board detection + piece recognition for screenshots and photos (pure Rust)
  web/      wasm-bindgen bindings: legal moves, PGN/FEN parsing and the lenient move reader, solver and reader entry points
site/
  index.html, css/, js/          the front end (no framework, no bundler)
  js/engine.js                   Stockfish in Web Workers: builds, threads, UCI, strength levels
  js/settings.js                 engine settings, kept in the browser
  js/cloud.js                    lichess cloud evaluations and endgame tablebases
  js/imports.js                  games from chess.com and lichess links and usernames
  js/library.js                  My games: every game of a chess.com account saved in the browser, browsed and downloaded
  js/zip.js                      zip files written and read in the browser (deflate with CompressionStream)
  js/many.js                     Review many games: reviews kept per game, the training plan and the mistakes list
  js/review.js                   game review (report, move by move, graphs, retry, reasons, threats, mistakes to puzzles)
  js/classify.js                 the move types (brilliant to blunder) and the sacrifice test
  js/explain.js                  what a move does, Stockfish's lines told in words, notes on a position
  js/coach.js                    the Play tab's coach
  js/class-icons.js              the move-type icons
  js/movetext.js                 numbered move text for the copy buttons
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

## Piece styles and boards

**Pieces** (`site/js/looks.js`, with the shapes in `site/js/art/shapes.js`): Standard (the cburnett set, recoloured),
Classic, Neon (a glowing outline of each piece), Glass, Metal, Marble, Wood, Candy, Papercraft, Crystal, Stained
glass, Contour, Newsprint, Sketch, 8-bit (hand-drawn 16×16 sprites) and LED (a dot matrix). All but Standard are
drawn in code from one set of piece outlines, so any colour works with any style. Each side's colour is kept light
for White and dark for Black (in OKLCH, lightness at least 0.72 for White and at most 0.42 for Black), so the two
sides never look alike, even sky blue against navy. There are fourteen White swatches (pale ones and brighter ones
such as amber, coral, sky and mint) and ten Black ones, and the rainbow swatch opens the app's own colour picker
(`site/js/color-picker.js`) rather than the system's: a square for how light and how vivid, a hue bar, and a hex
box. The square covers only the side's allowed lightness, so everything in it can be picked; a hex typed outside
the range is adjusted and the dialog says so. It works with a mouse, a finger or the keyboard (arrow keys, with
Shift for bigger steps; Home and End for the least and most vivid; Page Up and Page Down for the lightest and
darkest; Escape or Done closes it), updates the preview as you drag, and tells screen readers the colour in words.
Some styles suggest colours of their own (Neon: pink and violet).

**Boards** (`site/js/boards.js`): Slate, Tournament, Club, Walnut, Maple wood, Marble, Stone, Ice, Ocean, Coral,
Desert, Lavender, Candy, Mint, Forest, Sunset, Newsprint, 8-bit, Blueprint, Midnight, Charcoal, Cosmos, Neon grid
and High contrast. Each sets its squares, coordinates, move dots and highlights; some add a texture or a grid.

`tests/ui/looks-sheet.mjs` saves a contact sheet of every piece style in any two colours on any board
(`node looks-sheet.mjs out/sheet.png '#ffc2f4' '#35104f' --only neon,glass`), and `boards-sheet.mjs` one of every
board with a move, a selection and the move dots shown, for checking them by eye.

## Online play

GitHub Pages only serves files, so it can't pass moves between two players, and the app has no server of its
own. Moves go through public **Nostr relays** instead: free, open servers that forward short signed messages
between anyone connected to them. Nothing needs an account or costs anything, and no relay keeps these messages
(they use Nostr's short-lived kinds, 25061 and 25062, which relays pass on without storing).

- Each page load makes a new random key pair (secp256k1, the Schnorr signatures of BIP-340, in the WebAssembly
  module). Players looking for a game post a short notice every few seconds with their name, time control and
  piece style. The first two looking for the same time control are paired: one sends an offer, the other accepts.
- Everything after that goes straight to the opponent's key, encrypted with AES-GCM under a key both sides derive
  with ECDH (HKDF-SHA-256), so a relay sees only that two keys are exchanging messages. Every message is signed,
  and every message that isn't signed by its sender, or doesn't decrypt, is dropped.
- **Your opponent never learns your IP address**: nothing is sent straight between the two browsers. The relays
  do see it, as any website you visit does; a web page can't start a VPN, so anyone who wants to hide it from the
  relays too needs a VPN or Tor of their own.
- Each message goes to eight relays at once and is resent until the other side confirms it, so a relay that's
  down or drops messages doesn't stop the game (the tests play through a relay that drops a third of them).
  A player whose messages stop for 20 seconds is shown as disconnected. After a minute the other player is asked
  whether to claim the win, call it a draw or keep waiting (before the second move: abort or keep waiting); the
  game never ends on its own, and a player who comes back sees what was decided. Each side answers the other's
  keep-alive messages as they arrive, so a game in a background tab, whose timers the browser slows to once a
  minute, still counts as connected, and a page that becomes visible again reconnects and catches up at once.
  Two tabs of the same browser can play each other, and each keeps its own game for rejoining after a reload.
- **Fairness**: each side checks every move it receives for legality and that it's the sender's turn, and
  accepts only one new move at a time, so a modified page can't make illegal moves or moves for the other side.
  A takeback that crosses a move in transit comes out the same on both screens. Each player's own page keeps
  their clock; the time an opponent reports is accepted up to a small allowance for network delay (a lag quota,
  topped up a little every move), so a player on a slow connection isn't robbed of time, and a modified page
  can't gain more than about a second and a half a move, plus once a reserve of a tenth of the starting time
  (3 to 20 seconds). A page that never reports its own flag is flagged by its
  opponent's page 10 seconds after its time runs out there. Nothing can stop someone using an engine in another
  tab, which is one reason there's no rating.
- **Relays**: the list is under *Relays* in the online options, one `wss://` address per line (up to 16); it's
  kept in the browser, and *Use the defaults* restores the eight that ship with the app (`DEFAULT_RELAYS` in
  `site/js/relays.js`). Both players need at least one relay in common.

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
   **Every folder has to be there**, not just `site/`: the workflow builds the WebAssembly from `crates/`, so an
   upload that leaves out `crates/web/src` (or any of its files) deploys an old build. GitHub's *Add files via
   upload* takes at most 100 files at a time and skips dot-folders like `.github`, so git or GitHub Desktop is the
   safer way; if you upload in the browser, do it a folder at a time and check that `crates/web/src` lists
   `keys.rs`, `lib.rs` and `reader.rs`. `build.sh` checks that the WebAssembly has every function the site calls
   (`tools/check-wasm.mjs`), so a build from out-of-date Rust files fails with a list of what's missing instead of
   going live broken.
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
    build, even with one thread, so only one of the two 95 MB files is ever fetched. A download that makes no
    progress for 20 seconds (time the page spends in the background doesn't count) is started again once.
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
- Memory: a full-network engine takes about 360 MB plus its hash, and each extra thread about 45 MB more; a
  lite one about 60 MB. The app keeps a budget (on a phone 220 MB per GB the browser reports, at most 700 MB;
  on a computer 700, 1400 or 3200 MB) and closes idle engines before starting new ones, so a phone reviewing
  with the full network runs one engine with up to four threads instead of several copies.
- If the full network can't start (not enough memory, the download didn't finish, or it didn't start), a
  review switches to the lite network as a whole, says why at the top of the report, and the next ten minutes
  use the lite network straight away.
- An engine that doesn't answer within 20 seconds of starting (60 for the full network, one and a half times
  longer on each retry) is started again: three tries in all, two for the full network. A search that goes
  quiet for longer than its limits allow (15 seconds plus a little per node, or the move time plus 20 seconds),
  or doesn't answer a stop within 8 seconds, is restarted and repeated, twice at most. Time the page spends
  hidden or frozen doesn't count, so a phone that locks mid-review carries on when it wakes. The screen is kept
  awake during reviews where the browser allows it.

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
(cd tests/ui && node training2.mjs)                # coach, threats, Maia, reasons, drills, streak, cycles, openings, lichess sign-in, selection
(cd tests/ui && node library.mjs)                  # My games against a stand-in chess.com (about 15 s)
(cd tests/ui && node many.mjs)                     # Review many games from a zip, and the tab menus (about 40 s)
(cd tests/ui && node mobile.mjs)                   # a phone: memory, stalled downloads, hangs, the nav bar (about 60 s)
(cd tests/ui && node names.mjs)                    # checkmate patterns and opening names, no browser (0.2 s)
(cd tests/ui && node duel.mjs)                     # the Play menu, pass and play, and online games through local test relays (about 80 s)
(cd tests/ui && node duel.mjs live)                # an online game through the real public relays (needs the internet)
(cd tests/ui && node picker.mjs)                   # the colour picker: dragging, the hue bar, keys, typing, the limits, touch (about 15 s)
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
`training2.mjs` does the same for the newer features, nine browsers at once: coach mode warning before Nxe5
(naming the blunder, the opponent's best reply and the better move) and taking it back, stepping through the
coach's lines on the board, its verdict after a good move, its notes on the opponent's reply, *Which piece?* and
Stockfish's best lines (three different moves), threats, Maia answering 1.e4, a blunder explained in words with
its lines (and the top three lines filled in on request), clicking into a line and stepping through it, the
report's move-type table,
the review switching to a newly played game, moves copied from Play, Set up and Review, a pasted move list with
its piece letters missing read and reviewed, key-move stepping and the move-list setting, all eight drills, Streak and a
Woodpecker set of 50, a convert-the-win position, the opening trainer, the lichess sign-in round trip
against a stand-in lichess (no account needed), and a selected piece keeping its move dots while the engine
redraws the board (then moving by tap, and by a drag with a redraw in the middle of it). Puppeteer's request interception stalls Web Workers now and
then, so the tests intercept chess.com only before an engine starts.

`library.mjs` tests My games against a stand-in chess.com with 100 made-up games over four months, so it needs
no network: saving them all (with a rate limit on the way), the filters and paging, picking a game and stepping
through it, reviewing it, the downloads (the zip checked with Python's `zipfile`: every game, numbered newest
first, named and dated right; the PGN read back game by game; the backup), Progress from the saved games with
the network shut off, stopping, reloading and resuming without fetching finished months again, updating, removing
and restoring from the PGN and the backup, and an unknown player.

`many.mjs` tests Review many games with a zip of made-up games (three of them the same opening blunder) and no
network: reading the zip (each game once, for the right player), the time estimate, a full run at Fast depth with
every review kept, the plan and tables, the opening blunder found as a repeated mistake and drawn on the board,
adding positions to My mistakes, opening a game in Review at the mistake straight away, stopping a deeper run and
carrying on, the plan after a reload, the tab menus by keyboard and mouse, screenshots on desktop and phone, and a
game that can't be read (reviewed once, reported, and not offered again after a reload).
All the tests open pages through `tabs.mjs`, which opens a menu first when the page is in one.

`mobile.mjs` runs as an iPhone 13 (touch, a small screen and a phone's memory budget) with faults injected into
the page: engines that use a realistic amount of memory and fail to start beyond a set limit, a full-network
download that stalls and then fails, a book download that never finishes, an engine that never starts, one that
dies silently mid-search, and the page frozen for a few seconds. It checks that three full-network reviews in a
row (after a game in Play, with the top lines open) fit in memory, that Review many runs on a phone, that a failed
download leads to the lite network with a note within a minute and that the next review goes straight to lite,
that reviews finish through the hangs, and that the last control of every tab, and the practice button after
"I was White", clears the bottom navigation bar, also with large text.

`duel.mjs` tests the Play menu (its three pages, each opening on the starting position with only its own
controls and no engine running, the game against the computer coming back afterwards, and switching mid-game
refused), pass and play (the clock, the board turning, takebacks and draws by agreement, resigning, help
locked, running out of time, against a lone king too, pause, checkmate) and online play between two browsers with
their own storage, each scenario on its own local relay (`relay.mjs`, which checks every signature with its own
BIP-340 code and can drop, delay or hold messages): pairing, both players' names and piece styles, each keeping
their own board, clocks agreeing on both screens, a takeback, a move sent while every connection was cut, a
declined draw, resigning, a rematch with colours swapped, rejoining after a reload, an illegal move and a move
list that plays for both sides (both ignored), a takeback accepted while the other player's next move was in
transit, a draw offer accepted after a move, leaving after the game, aborting, running out of time, a silent
opponent (keep-alives still answered by a page whose timers have stopped; the claim-the-win prompt, and the other
side told when it comes back), two tabs of one browser playing each other with one reloaded mid-game, and eight
moves through a relay that drops 35% of messages with a second relay that's down. `node duel.mjs live` (not part
of the normal run) plays a game between two browsers through the real public relays: pairing, moves, a takeback,
the clocks and resigning. `node relay.mjs 8799` runs the relay on its own for trying the app by hand (put
`ws://localhost:8799` in the relay list).

`picker.mjs` tests the colour picker: no system colour input anywhere, opening it focuses the square, dragging
past its corner gives the darkest and most vivid White allowed, the hue bar, the keys, a dark colour typed for
White being lightened (and white typed for Black darkened) with the note saying so, a swatch chosen while it's
open updating it, one side's picker closing the other's, Escape closing only the picker, 48 random picks all
inside each side's range, a finger drag on a phone, and the dark theme.

`smoke.mjs` also checks the board itself: the promotion picker closes on Escape, on a tap outside the board and
when the position changes, and works from the keyboard; a cancelled touch drag makes no move; and a second finger
on the screen doesn't end the first finger's drag.

`look.mjs <label>` isn't a test: it fills every page with real content (a reviewed game, a library of games, a
training plan, a game in progress) and saves screenshots of each at desktop, laptop and phone sizes to
`out/look/<label>/`, plus dark-mode, board-sheet and menu shots, for checking the layout by eye. Other sizes:
`SIZES=desktop,laptop,tablet,phone,small node look.mjs <label>`.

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
Zuidhof). The Standard pieces are the "cburnett" set by Colin M.L. Burnett (via lichess); the other piece styles
and the boards are this project's own. shakmaty is GPLv3. The rest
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
