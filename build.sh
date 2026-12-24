#!/usr/bin/env bash
# Builds the Rust crates to WebAssembly and writes the browser bindings to site/pkg.
#   ./build.sh            full build (solver + image reader)
#   ./build.sh --lite     chess helpers only (fast, for UI work)
set -euo pipefail
cd "$(dirname "$0")"

FEATURES=()
if [[ "${1:-}" == "--lite" ]]; then FEATURES=(--no-default-features); fi

cargo build --release --target wasm32-unknown-unknown \
  --manifest-path crates/web/Cargo.toml "${FEATURES[@]}"

wasm-bindgen --target web --no-typescript --out-dir site/pkg \
  crates/web/target/wasm32-unknown-unknown/release/web.wasm

if command -v wasm-opt >/dev/null; then
  wasm-opt -O3 \
    --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
    --enable-mutable-globals --enable-reference-types --enable-multivalue \
    site/pkg/web_bg.wasm -o site/pkg/web_bg.wasm
fi
ls -la site/pkg
