# AUDIT_REPORT.md — Baseline & Post-Repair Audit

## Scope
Full audit of AETHER // NET-HUD covering frontend modules, backend Express server, Netlify Functions, shared security helpers, Service Worker, IndexedDB v2, Rust/WASM core, deployment manifests, dependencies, and obsolete files.

## Key Baseline Findings & Dispositions

| ID | Category | Baseline Finding | Severity | Disposition |
|---|---|---|---|---|
| A-01 | SSRF / IP Parsing | Hostname string checks missed expanded IPv4-mapped IPv6 (`::ffff:7f00:1`), Teredo/NAT64/6to4 private ranges, octal/short IPv4, and DNS answers pointing to private IPs. | High | **FIXED AND VERIFIED** |
| A-02 | DNS Rebinding | Outbound HTTP checker used unpinned `fetch()` and exited silently past redirect limit. | High | **FIXED AND VERIFIED** (Express socket-pinned; Netlify pre-flight DNS documented) |
| A-03 | Proxy Trust | `app.set('trust proxy', true)` and unconditional `x-forwarded-for` allowed client IP spoofing and rate-limit bypass. | High | **FIXED AND VERIFIED** |
| A-04 | Script CSP | ~2,000-line inline `<script>` blocked strict `script-src` CSP without `'unsafe-inline'`. | Medium | **FIXED AND VERIFIED** (extracted to `js/aether-app.js?v=7`) |
| A-05 | Upload Timing | Buffered Netlify upload measured `Buffer.byteLength` duration as Mbps; Express mixed server receive time with network throughput. | Medium | **FIXED AND VERIFIED** (`mbps: null`, client computes from `xhr.upload.onload`) |
| A-06 | SW Cache Scope | `sw.js` deleted all origin caches on `activate` and `CLEAR_CACHE`. | Medium | **FIXED AND VERIFIED** (scoped to `aether-offline-*`) |
| A-07 | Stale SW Runtime | Unversioned JS URLs allowed old SW cache to pair v1 `aether-runtime.js` with v2 `aod-views.js` (`DB.getAll is not a function`). | High | **FIXED AND VERIFIED** (`?v=7` + network-first JS/CSS + `SW_UPDATED` + init guard) |
| A-08 | WASM Edge Cases | Raw `wasm/aether_core.wasm` returns `NaN` on `NaN` input; `build-wasm.sh` risked overwriting zero-import WASM with `wasm-bindgen` output. | Medium | **FIXED AND VERIFIED** (JS wrapper guards + `build-wasm.sh` verifier); Rust rebuild **BLOCKED BY ENVIRONMENT** |
| A-09 | Input & DoH Limits | Duplicate array query params fell back to defaults; DNS `type` coerced silently; DoH JSON body size uncapped; `checkMonitor` lacked client timeout. | Low–Medium | **FIXED AND VERIFIED** |
| A-10 | Obsolete Files | Unused legacy `manifest.json` and `generate.sh` remained in root. | Low | **FIXED AND VERIFIED** (deleted) |
| A-11 | Dependency Audit | Check lockfile packages (`bun.lock`). | Info | **VERIFIED** (`bun audit`: 0 vulnerabilities across 67 packages) |
| A-12 | Rate Limiter Scope | In-memory `Map` is per-instance fixed-window only. | Medium (prod multi-instance) | **DOCUMENTED** (bounded eviction + `Retry-After`; edge rate limit recommended) |
