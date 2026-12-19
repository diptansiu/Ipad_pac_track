# CHANGELOG_ENGINEERING.md — Engineering Change Log

## 2026-12-18 — Full Audit, Security Hardening, Repairs & Verification

### Security (Stage 1)
- Replaced string-based IP checks in `netlify/functions/_shared.js` with strict canonical byte-level IPv4/IPv6 parsing (`parseIpv4Strict`, `parseIpv6ToBytes`, `isPrivateOrLoopbackIp`), blocking private, loopback, link-local, metadata, multicast, reserved, CGNAT, 6to4-private, Teredo, NAT64, IPv4-mapped IPv6, and obfuscated numeric IPv4 addresses.
- Added `resolveAndValidatePublicHost()` validating every DNS record before outbound HTTP checks.
- Implemented `pinnedHttpsRequest()` in `server.js` using `node:https` custom `lookup` to pin TCP sockets to the DNS-validated public IP.
- Added pre-flight DNS validation on every redirect hop in `netlify/functions/http-check.js` and explicit errors past `MAX_HTTP_CHECK_REDIRECTS` (3).
- Replaced `app.set('trust proxy', true)` with safe `parseTrustProxy(process.env.TRUST_PROXY)` defaulting to `false` (rejecting unrestricted `true` and invalid bare numbers like `'99'`).
- Restricted Netlify `x-forwarded-for` fallback behind opt-in `TRUST_X_FORWARDED_FOR=true` with IP literal validation.
- Extracted inline `<script>` from `index.html` into `js/aether-app.js?v=7` and enabled strict CSP (`script-src 'self' 'wasm-unsafe-eval'`), HSTS, CORP, `nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
- Bounded fixed-window in-memory rate limiter (`MAX_RATE_BUCKETS = 5000`, oldest-entry eviction) and added `Retry-After` headers.

### Backend Reliability (Stage 2)
- Fixed Express & Netlify `speed-upload` discrepancy: both return verified `bytes`, `serverReceiveMs`/`serverProcessMs`, `mbps: null`, and `timingSource: 'client-required'`.
- Added strict array query-param rejection (`400`), strict `validateDnsType()` (`A`/`AAAA`), 64 KB DoH JSON body size caps on both backends, and explicit `probeKind: 'http'` / `isIcmp: false` metadata on `/api/ping`.
- Exported `createApp()` from `server.js` for isolated ephemeral-port integration testing.

### Frontend, IndexedDB & PWA (Stage 3)
- Fixed stale-cache skew bug (`DB.getAll is not a function`) using `?v=7` asset versioning, network-first JS/CSS with offline fallback in `sw.js`, `registration.update()`, and a safe runtime check in `AodViews.init`.
- Scoped `sw.js` (`aether-offline-v7`) cleanup strictly to `aether-offline-*` prefix, added quota-safe puts, and broadcast `SW_UPDATED` events.
- Hardened `IDBStore` with `onversionchange`, `onabort`, corrupted-record filtering, backup `schemaVersion` checks, and prototype-pollution guards.
- Fixed client-side upload timing in `js/aether-app.js` using `xhr.upload.onload` (separating `uploadDurationMs` from `serverLatencyMs`).
- Added client-side `AbortController` timeout to `AodViews.checkMonitor()`.

### Rust/WASM, Tests, Cleanup & Docs (Stages 4–8)
- Verified `wasm/aether_core.wasm` (365 B, 0 imports, 4 exports); added finite/non-negative guards in `js/aether-runtime.js` and `src/telemetry.rs`; hardened `build-wasm.sh` to verify 0 imports and required exports before replacing the binary.
- Created `tests/run-all.mjs` (`npm test`: 17/17 passing) and updated `package.json` scripts (`test`, `build`, `lint`).
- Removed obsolete `manifest.json` and `generate.sh`.
- Added `.env.example`, updated `netlify.toml` and `_headers`, rewrote `README.md`, and generated all lifecycle reports.
