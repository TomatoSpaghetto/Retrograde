#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
VERSION="19.0.2"
LITE_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --lite-only) LITE_ONLY=1 ;;
    --version) VERSION="$2"; shift ;;
    *) VERSION="$1" ;;
  esac
  shift
done
tmp="$(mktemp -d)"
(cd "$tmp" && npm pack "stockfish@$VERSION" >/dev/null && tar xzf "stockfish-$VERSION.tgz")
mkdir -p site/vendor/stockfish
files=(stockfish-19-lite-single stockfish-19-lite)
if [[ $LITE_ONLY == 0 ]]; then files+=(stockfish-19-single stockfish-19); fi
for f in "${files[@]}"; do
  cp "$tmp/package/bin/$f.js" "$tmp/package/bin/$f.wasm" site/vendor/stockfish/
done
cp "$tmp/package/Copying.txt" site/vendor/stockfish/LICENSE.txt
rm -rf "$tmp"
sed -i.bak 's/LOCAL_STOCKFISH = false/LOCAL_STOCKFISH = true/' site/js/config.js && rm -f site/js/config.js.bak
ls -la site/vendor/stockfish
