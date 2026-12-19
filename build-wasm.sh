#!/usr/bin/env bash
set -euo pipefail

# Build lean release WebAssembly binary for AETHER // AOD Network Tracker.
# Requires: rustup target add wasm32-unknown-unknown && cargo install wasm-pack
if ! command -v cargo >/dev/null 2>&1; then
  echo "Error: Rust toolchain (cargo) is not installed on this machine." >&2
  echo "Install via: https://rustup.rs" >&2
  exit 1
fi

rustup target add wasm32-unknown-unknown >/dev/null 2>&1 || true

if command -v wasm-pack >/dev/null 2>&1; then
  echo "Building with wasm-pack (release, web target)..."
  wasm-pack build --target web --release --out-dir pkg
  cp pkg/aether_net_hud_bg.wasm wasm/aether_core.wasm
else
  echo "wasm-pack not found; compiling standalone wasm32 module with cargo..."
  cargo build --target wasm32-unknown-unknown --release
  cp target/wasm32-unknown-unknown/release/aether_net_hud.wasm wasm/aether_core.wasm
fi

if command -v wasm-opt >/dev/null 2>&1; then
  echo "Optimizing wasm/aether_core.wasm with wasm-opt -Oz..."
  wasm-opt -Oz wasm/aether_core.wasm -o wasm/aether_core.wasm
fi

mkdir -p dist
cp -r index.html manifest.webmanifest sw.js icon.svg css fonts icons js wasm dist/
echo "Build complete. Static offline-ready bundle written to dist/."
ls -lh wasm/aether_core.wasm
