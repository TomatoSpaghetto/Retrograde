#!/usr/bin/env bash
# Downloads the official Stockfish.js lite single-threaded build from npm into site/vendor/stockfish.
# Optional: without it the app loads Stockfish from the jsDelivr CDN instead.
set -euo pipefail
cd "$(dirname "$0")"
VERSION="${1:-19.0.2}"
tmp="$(mktemp -d)"
(cd "$tmp" && npm pack "stockfish@$VERSION" >/dev/null && tar xzf "stockfish-$VERSION.tgz")
mkdir -p site/vendor/stockfish
cp "$tmp/package/bin/stockfish-19-lite-single.js" "$tmp/package/bin/stockfish-19-lite-single.wasm" site/vendor/stockfish/
cp "$tmp/package/Copying.txt" site/vendor/stockfish/LICENSE.txt
rm -rf "$tmp"
sed -i.bak 's/LOCAL_STOCKFISH = false/LOCAL_STOCKFISH = true/' site/js/config.js && rm -f site/js/config.js.bak
ls -la site/vendor/stockfish
