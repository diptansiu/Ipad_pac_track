//! WebAssembly bindings for AETHER // AOD Network Tracker.
//! Built with `wasm-bindgen` for lean, single-threaded execution on iPadOS Safari.

use wasm_bindgen::prelude::*;

pub mod telemetry;

#[wasm_bindgen]
pub fn compute_stability(avg_rtt_ms: f64, jitter_ms: f64, loss_pct: f64) -> f64 {
    telemetry::compute_stability(avg_rtt_ms, jitter_ms, loss_pct)
}

#[wasm_bindgen]
pub fn compute_jitter(prev_jitter_ms: f64, rtt_ms: f64, prev_rtt_ms: f64) -> f64 {
    telemetry::compute_jitter(prev_jitter_ms, rtt_ms, prev_rtt_ms)
}

#[wasm_bindgen]
pub fn compute_mbps(bytes: f64, duration_ms: f64) -> f64 {
    telemetry::compute_mbps(bytes, duration_ms)
}

#[wasm_bindgen]
pub fn compute_loss_pct(sent: f64, lost: f64) -> f64 {
    telemetry::compute_loss_pct(sent, lost)
}

#[wasm_bindgen]
pub fn summarize_rtt(samples: &[f64]) -> Vec<f64> {
    match telemetry::summarize_rtt(samples) {
        Some((min, max, avg)) => vec![min, max, avg],
        None => vec![],
    }
}
