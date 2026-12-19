# AETHER // NET-HUD — Persistent Engineering Progress Log

Last updated: 2026-12-18

## Backup & Baseline Status
- An initial snapshot of the pre-audit workspace was created in `/tmp/aether-baseline`, diffed during Phase 9 validation, and removed after verification completed.
- No `.git` repository is initialized in the workspace. Platform-preserved media files under `public/assets/aistudio/` and `metadata.json` remain untouched.

## Phase Status Summary

| Phase | Scope | Status | Evidence |
|---|---|---|---|
| **Phase 0** | Full file inventory, dependency map, toolchain check, baseline audit | **VERIFIED** | Inventoried all files; confirmed Node `v22.24.0`, npm `10.9.9`, Bun `1.4.5`; confirmed `bun audit` checked 67 packages with **0 vulnerabilities**; confirmed `rustc`, `cargo`, `wasm-pack`, `trunk`, and `netlify-cli` are not installed. |
| **Phase 1** | Security hardening (SSRF, DNS rebinding, `TRUST_PROXY`, CSP, HSTS, rate limiting, input validation) | **FIXED AND VERIFIED** | Upgraded `netlify/functions/_shared.js`, `server.js`, `netlify/functions/http-check.js`, `netlify.toml`, `_headers`, and extracted inline `<script>` to `js/aether-app.js?v=7` for strict `script-src 'self' 'wasm-unsafe-eval'`. |
| **Phase 2** | Backend reliability (upload timing honesty, redirect cap, DoH schema/size validation, HTTP vs ICMP labeling) | **FIXED AND VERIFIED** | Both Express and Netlify `speed-upload` return verified `bytes`, `serverReceiveMs`/`serverProcessMs`, and `mbps: null` (`timingSource: 'client-required'`); client computes throughput from `xhr.upload.onload`. Added 64 KB DoH JSON response cap on both backends, explicit redirect-limit errors, and `probeKind: "http"` / `isIcmp: false`. |
| **Phase 3** | Frontend, IndexedDB v2, SW cache isolation, client timeouts | **FIXED AND VERIFIED** | Scoped `sw.js` (`aether-offline-v7`) cleanup strictly to `aether-offline-*`, added quota-safe puts and `SW_UPDATED` broadcasts, hardened `IDBStore` (`onversionchange`, `onabort`, schema & prototype-pollution guards), and added `AbortController` timeout to `checkMonitor()` in `js/aod-views.js`. |
| **Phase 4** | Rust & WASM verification | **VERIFIED (binary) / FIXED BUT NOT VERIFIED (Rust source)** | Verified `wasm/aether_core.wasm` (365 B, 0 imports, 4 exports: `compute_stability`, `compute_jitter`, `compute_mbps`, `compute_loss_pct`). Added finite/non-negative guards in `js/aether-runtime.js` (verified) and `src/telemetry.rs` (not recompiled; no Rust toolchain in container). Hardened `build-wasm.sh` to enforce zero imports and required exports before replacing the binary. |
| **Phase 5** | Automated QA suite (`tests/run-all.mjs`) | **FIXED AND VERIFIED** | Added `npm test` running 17 automated suites covering IPv4/IPv6/mapped-IPv6 parsing, DNS rebinding, protocol-relative & HTTP-downgrade redirects, redirect loops, proxy spoofing, rate limiting + `Retry-After`, CSP, private file blocking, all Express & Netlify routes, oversized DoH body, WASM math, runtime guards, IDB backup validation, SW cache isolation, diagnostic engines, and static XSS checks. |
| **Phase 6** | Project cleanup | **FIXED AND VERIFIED** | Removed obsolete `manifest.json` (aliased to `manifest.webmanifest` in Express) and unused `generate.sh`. Preserved `service-worker.js` shim, `metadata.json`, and `public/assets/aistudio/*`. |
| **Phase 7** | Deployment config (Express & Netlify) | **VERIFIED (config/handlers)** | Verified `netlify.toml` and `_headers` match strict CSP/HSTS/CORP/MIME rules and API redirects. Live Netlify deploy **not** performed (rule 7 + `netlify-cli` absent). |
| **Phase 8** | Documentation | **FIXED AND VERIFIED** | Rewrote `README.md` (14 sections), created `walkthrough.md` artifact (`# Security Summary` + `## PoC Verification`), and created this `PROGRESS.md`. |
| **Phase 9** | Final validation | **VERIFIED** | Re-run after final second-pass edits (see exact next section). |

## Second-Pass Hardening Applied
1. Added client-side `AbortController` timeout to `AodViews.checkMonitor()` (`js/aod-views.js`) so stalled monitor requests cannot wedge the foreground scheduler.
2. Added a 64 KB response-size guard before `JSON.parse()` on `/api/dns-check` in both `server.js` and `netlify/functions/dns-check.js`.
3. Expanded `tests/run-all.mjs` to explicitly verify protocol-relative redirect blocking (`//127.0.0.1/secret`), HTTP downgrade redirect blocking (`http://example.com/`), and oversized DoH JSON rejection.

## Known Limitations & Exact Next Actions (External Machine)
1. **Recompile Rust/WASM** (when `rustc`/`cargo` with `wasm32-unknown-unknown` is available):
   - Run `cargo test` to verify `src/telemetry.rs` unit tests.
   - Run `npm run build:wasm` to rebuild and auto-verify zero-import `wasm/aether_core.wasm`.
   - Re-run `npm test`.
2. **Netlify CLI & Cloud Verification** (when ready to deploy):
   - Run `npx netlify-cli dev` locally to test full `netlify.toml` redirects and header rules.
   - Configure `ALLOWED_ORIGINS` (and `TRUST_X_FORWARDED_FOR` only if required) before any authorized production deploy.
3. **Real-Device Browser QA**:
   - Test offline launch via `Add to Home Screen`, IndexedDB persistence across reloads, touch targets, and Print/PDF export on **iPadOS Safari**, **iOS Safari**, **Android Chrome**, and **Firefox**.
4. **Architectural Limits (Documented, Not Defects)**:
   - Netlify Functions `fetch()` cannot pin TCP sockets across DNS lookup and connect (use Express `server.js` for socket-pinned checks).
   - Rate limiter is per-instance fixed-window in-memory (not distributed or sliding-window).
   - Browsers cannot perform raw ICMP ping, traceroute, OS DNS inspection, Wi-Fi radio telemetry, or closed-app background monitoring.
