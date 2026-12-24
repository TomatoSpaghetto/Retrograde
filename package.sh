#!/usr/bin/env bash
# Zips the project source (no build output, no downloaded third-party files) to ../retrograde-source.zip.
set -euo pipefail
cd "$(dirname "$0")"
out="$(cd .. && pwd)/retrograde-source.zip"
rm -f "$out"
zip -qr "$out" . \
  -x '*/target/*' '*/node_modules/*' 'tests/ui/out/*' 'assets/*' \
     'site/vendor/*' 'site/_cdn/*' 'site/pkg/*' \
     'crates/vision/testdata/*' 'crates/retro/wasm-check/node_modules/*' \
     '*.png' '*.jpg' '*.tgz' '.git/*' '*/.git/*'
ls -la "$out"
