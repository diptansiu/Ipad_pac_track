# KNOWN_LIMITATIONS.md — Honest Technical & Environment Limitations

1. **Browser Sandbox Limits** (fundamental to web apps):
   - No raw ICMP ping, traditional hop-by-hop traceroute, OS DNS config inspection, Wi-Fi SSID/signal metadata (iPadOS/Safari), MAC/LAN discovery, router config/per-device traffic, or other-app traffic inspection.
   - HTTP probes are explicitly labeled `probeKind: "http"` and `isIcmp: false`.
   - DoH latency measures HTTPS resolver round-trip timing, not OS system DNS.
2. **Background Execution**:
   - iPadOS/Safari suspends closed PWAs; website uptime monitors run only while the app is open unless backed by an external scheduler.
3. **Serverless Runtime Limits (Netlify Functions)**:
   - Single request/response body cap is `5 MB` (use Express for `10 MB` downloads / `12 MB` uploads).
   - Serverless `fetch()` cannot pin TCP sockets between pre-flight DNS validation and connect. Use standalone Express (`server.js`) when socket-level DNS-rebinding defense is required.
4. **Rate Limiter Scope**:
   - The built-in limiter in `netlify/functions/_shared.js` is an **in-memory, per-instance fixed-window** limiter (not distributed across instances and not sliding-window). Deploy CDN/edge rate limiting for multi-instance public production traffic.
5. **CSP Inline Styles**:
   - `script-src` is strictly `'self' 'wasm-unsafe-eval'` (zero inline scripts), while `style-src` retains `'unsafe-inline'` for the existing HUD stylesheet in `index.html`.
6. **Environment-Blocked Verification in This Container**:
   - `rustc`, `cargo`, `wasm-pack`, and `trunk` are absent; `src/telemetry.rs` edits have not been compiled into a new WASM binary (existing verified 365-byte `wasm/aether_core.wasm` is retained, and JS runtime wrappers guard `NaN`/negative inputs).
   - `netlify-cli` is absent; `netlify dev` and live Netlify cloud deploys were not run.
   - Real-device browser testing on iPadOS Safari, iOS Safari, Android Chrome, and Firefox was not run here.
7. **Baseline Snapshot Cleanup**:
   - The temporary `/tmp/aether-baseline` copy created before Phase 1 repairs was diffed during final verification and removed afterward. No `.git` repo exists in the container workspace.
