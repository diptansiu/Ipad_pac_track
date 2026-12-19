#!/usr/bin/env bash
set -euo pipefail

# Build lean standalone WebAssembly binary for AETHER // AOD Network Tracker.
# Note: js/aether-runtime.js loads /wasm/aether_core.wasm directly with ZERO imports
# (`WebAssembly.instantiateStreaming(resp, {})`). Do NOT overwrite it with a
# wasm-bindgen glue-dependent .wasm file.
#
# Required: rustup target add wasm32-unknown-unknown
# Optional: wasm-opt (from binaryen) for extra size optimization.
if ! command -v cargo >/dev/null 2>&1; then
  echo "Error: Rust toolchain (cargo) is not installed on this machine." >&2
  echo "Install via: https://rustup.rs" >&2
  echo "Retaining existing verified wasm/aether_core.wasm artifact." >&2
  exit 1
fi

rustup target add wasm32-unknown-unknown >/dev/null 2>&1 || true

MODE="${1:-standalone}"
if [ "$MODE" = "bindgen" ]; then
  if ! command -v wasm-pack >/dev/null 2>&1; then
    echo "Error: wasm-pack is not installed." >&2
    exit 1
  fi
  echo "Building wasm-bindgen package into pkg/ (does NOT overwrite standalone wasm/aether_core.wasm)..."
  wasm-pack build --target web --release --out-dir pkg
  exit 0
fi

echo "Building standalone wasm32-unknown-unknown module..."
cargo build --target wasm32-unknown-unknown --release
CANDIDATE="target/wasm32-unknown-unknown/release/aether_net_hud.wasm"

if command -v wasm-opt >/dev/null 2>&1; then
  echo "Optimizing with wasm-opt -Oz..."
  wasm-opt -Oz "$CANDIDATE" -o "${CANDIDATE}.opt"
  CANDIDATE="${CANDIDATE}.opt"
fi

# Verify exports and zero imports before replacing the production artifact
node --input-type=module -e "
import fs from 'node:fs';
const buf = fs.readFileSync('$CANDIDATE');
const mod = await WebAssembly.compile(buf);
const imports = WebAssembly.Module.imports(mod);
const exports = WebAssembly.Module.exports(mod).map(e => e.name);
const required = ['compute_stability', 'compute_jitter', 'compute_mbps', 'compute_loss_pct'];
if (imports.length !== 0) {
  console.error('Refusing to replace wasm/aether_core.wasm: module has imports:', imports);
  process.exit(1);
}
for (const fn of required) {
  if (!exports.includes(fn)) {
    console.error('Refusing to replace wasm/aether_core.wasm: missing export', fn);
    process.exit(1);
  }
}
console.log('Verified zero-import standalone WASM exports:', exports.join(', '));
"

cp "$CANDIDATE" wasm/aether_core.wasm
echo "Updated wasm/aether_core.wasm successfully."
ls -lh wasm/aether_core.wasm
