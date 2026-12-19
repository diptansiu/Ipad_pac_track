//! Pure telemetry math engine for AETHER // AOD Network Tracker.
//! No SharedArrayBuffer, no threading, no external runtime dependencies.

fn sanitize_non_neg(v: f64) -> f64 {
    if v.is_finite() && v >= 0.0 { v } else { 0.0 }
}

/// Compute connection stability score (0..=100) from average RTT, jitter, and packet loss.
pub fn compute_stability(avg_rtt_ms: f64, jitter_ms: f64, loss_pct: f64) -> f64 {
    let rtt = sanitize_non_neg(avg_rtt_ms);
    let jit = sanitize_non_neg(jitter_ms);
    let loss = sanitize_non_neg(loss_pct);
    let raw = 100.0 - (rtt * 0.14) - (jit * 0.35) - (loss * 3.0);
    let rounded = raw.round();
    rounded.clamp(0.0, 100.0)
}

/// Exponentially smoothed RTT jitter in milliseconds.
pub fn compute_jitter(prev_jitter_ms: f64, rtt_ms: f64, prev_rtt_ms: f64) -> f64 {
    let prev = sanitize_non_neg(prev_jitter_ms);
    let rtt = sanitize_non_neg(rtt_ms);
    let prev_rtt = sanitize_non_neg(prev_rtt_ms);
    let delta = (rtt - prev_rtt).abs();
    ((prev * 0.6) + (delta * 0.4)).round()
}

/// Throughput in megabits per second from bytes transferred and elapsed milliseconds.
pub fn compute_mbps(bytes: f64, duration_ms: f64) -> f64 {
    if !bytes.is_finite() || !duration_ms.is_finite() || duration_ms <= 0.0 || bytes <= 0.0 {
        return 0.0;
    }
    let denom = if duration_ms < 1.0 { 1.0 } else { duration_ms };
    (bytes * 8.0) / denom / 1000.0
}

/// Packet loss percentage (0.0..=100.0).
pub fn compute_loss_pct(sent: f64, lost: f64) -> f64 {
    if !sent.is_finite() || !lost.is_finite() || sent <= 0.0 || lost <= 0.0 {
        return 0.0;
    }
    ((lost / sent) * 100.0).clamp(0.0, 100.0)
}

/// Simple rolling window summary stats: (min, max, avg) for non-negative finite RTT samples.
pub fn summarize_rtt(samples: &[f64]) -> Option<(f64, f64, f64)> {
    let mut count = 0usize;
    let mut sum = 0.0;
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;

    for &v in samples {
        if v.is_finite() && v >= 0.0 {
            if v < min { min = v; }
            if v > max { max = v; }
            sum += v;
            count += 1;
        }
    }

    if count == 0 {
        None
    } else {
        Some((min, max, (sum / count as f64).round()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stability_bounds_and_nan() {
        assert_eq!(compute_stability(20.0, 4.0, 0.0), 96.0);
        assert_eq!(compute_stability(2000.0, 500.0, 100.0), 0.0);
        assert_eq!(compute_stability(0.0, 0.0, 0.0), 100.0);
        assert_eq!(compute_stability(f64::NAN, -5.0, f64::INFINITY), 100.0);
    }

    #[test]
    fn jitter_and_throughput() {
        assert_eq!(compute_jitter(10.0, 50.0, 30.0), 14.0);
        assert_eq!(compute_jitter(f64::NAN, 20.0, 10.0), 4.0);
        let mbps = compute_mbps(1_048_576.0, 1000.0);
        assert!((mbps - 8.388608).abs() < 0.001);
        assert_eq!(compute_mbps(f64::NAN, 1000.0), 0.0);
        assert_eq!(compute_mbps(1000.0, 0.0), 0.0);
        assert_eq!(compute_loss_pct(10.0, 2.0), 20.0);
        assert_eq!(compute_loss_pct(10.0, 20.0), 100.0);
        assert_eq!(compute_loss_pct(0.0, 0.0), 0.0);
        assert_eq!(compute_loss_pct(10.0, -3.0), 0.0);
    }
}
