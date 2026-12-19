# WASM_BUILD_REPORT.md — Rust & WebAssembly Verification

## Artifact Details
- **Path**: `wasm/aether_core.wasm`
- **Size**: `365` bytes
- **Imports**: `[]` (zero imports — standalone module)
- **Required Exports Verified**:
  - `compute_stability` (function)
  - `compute_jitter` (function)
  - `compute_mbps` (function)
  - `compute_loss_pct` (function)

## Reference Test Results (Executed via Node.js `WebAssembly.instantiate`)
- `compute_stability(20, 4, 0)` → `96` (PASS)
- `compute_stability(2000, 500, 100)` → `0` (PASS)
- `compute_stability(0, 0, 0)` → `100` (PASS)
- `compute_jitter(10, 50, 30)` → `14` (PASS)
- `compute_mbps(1048576, 1000)` → `8.388608` (PASS)
- `compute_mbps(1048576, 0)` → `0` (PASS)
- `compute_loss_pct(10, 2)` → `20` (PASS)
- `compute_loss_pct(0, 0)` → `0` (PASS)
- `compute_loss_pct(10, 15)` → `100` (PASS)

## Edge-Case Finding & Mitigation
- Raw `wasm/aether_core.wasm` returns `NaN` when passed `NaN` (e.g., `compute_stability(NaN, 0, 0)` → `NaN`).
- **Runtime mitigation (VERIFIED)**: `js/aether-runtime.js` sanitizes all arguments to finite non-negative numbers before invoking WASM or JS fallback (`computeStability(NaN, -5, Infinity)` → `100`, `computeJitter(NaN, 20, 10)` → `4`, `computeMbps(NaN, 1000)` → `0`, `computeLossPct(NaN, 5)` → `0`).
- **Source update (FIXED BUT NOT VERIFIED)**: Matching `sanitize_non_neg` and `is_finite()` guards plus unit tests were added to `src/telemetry.rs`.

## Build Pipeline Hardening
- `build-wasm.sh` now defaults to standalone `cargo build --target wasm32-unknown-unknown --release` and **verifies zero imports and all 4 required exports via Node.js before overwriting `wasm/aether_core.wasm`**.
- Optional `bash build-wasm.sh bindgen` outputs `wasm-bindgen` artifacts into `pkg/` without overwriting the standalone zero-import binary.

## Environment Limitation
- `rustc`, `cargo`, `wasm-pack`, and `trunk` are **not installed** in this cloud container.
- The existing verified 365-byte `wasm/aether_core.wasm` binary was retained intact. No Rust compilation success is claimed.
