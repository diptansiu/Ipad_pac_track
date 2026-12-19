# AETHER // NET-HUD (AOD Network Tracker)

An offline-first Progressive Web App (PWA) for HTTP-based Internet diagnostics, throughput measurement, multi-target comparison, history charting, uptime monitoring, and portable reporting. Designed for iPadOS, mobile, and desktop browsers with a dark glassmorphism HUD.

## 1. Project Overview
- Monitor HTTP-based round-trip latency, jitter, packet loss, stability, download speed, and upload speed.
- Compare multiple built-in and custom targets side-by-side.
- Inspect connection history charts with range filters, zoom controls, accessible summaries, and daily/weekly buckets.
- Run rule-based diagnostics (13 rules across 7 use-case quality scores), DoH DNS comparisons, SSRF-protected HTTPS endpoint checks, and opt-in privacy/WebRTC exposure checks.
- Track foreground website uptime monitors while the app is open, and export CSV (formula-escaped), JSON, TXT, Markdown, and print/PDF reports.
- Work offline for cached UI, settings, history, logs, and local reports with strict source labeling (`LIVE`, `SIMULATED`, `CACHED`, `UNAVAILABLE`).

## 2. Architecture
- **Frontend SPA**: Static HTML/CSS/JS with zero external font CDNs, zero inline `<script>` tags, zero `innerHTML` writes, and a strict `script-src 'self' 'wasm-unsafe-eval'` Content Security Policy.
- **Compute Core**: Lean standalone WebAssembly module (`/wasm/aether_core.wasm`, 365 bytes, zero imports) loaded directly by `js/aether-runtime.js` with finite/non-negative input guards and an identical JS fallback.
- **Persistence & Offline**: IndexedDB v2 (`aether_net_db`, 12 object stores, non-destructive upgrades, `onversionchange`/`onabort` handling, backup schema & prototype-pollution validation) paired with Service Worker `aether-offline-v7` strictly scoped to the `aether-offline-*` cache prefix.
- **Dual Backend Runtime**: Shared security and validation logic in `netlify/functions/_shared.js` powers both standalone Express (`server.js`) and Netlify Functions (`netlify/functions/*`).

## 3. Directory Structure
```text
├── index.html                        # App shell & 9 modular views (no inline <script>)
├── css/
│   ├── fonts.css                     # Self-hosted Space Grotesk & JetBrains Mono @font-face
│   └── aod-modules.css               # Glass HUD styles for all 9 views, print & accessibility
├── fonts/                            # Bundled local WOFF2 fonts
├── icons/                            # PWA icons (192, 512, maskable, apple-touch-icon)
├── icon.svg                          # Vector app icon
├── js/
│   ├── aether-runtime.js             # WASM loader, ApiConfig, IndexedDB v2, SW controller
│   ├── aod-engines.js                # Pure quality, diagnostics, bufferbloat, alerts, reports
│   ├── aod-views.js                  # Zero-innerHTML controller for extended views & monitors
│   └── aether-app.js                 # Core HUD telemetry, charts, upload timing & lifecycle
├── wasm/
│   └── aether_core.wasm              # Verified zero-import standalone WASM binary (365 B)
├── src/
│   ├── lib.rs                        # Rust wasm-bindgen bindings
│   └── telemetry.rs                  # Pure Rust telemetry math + unit tests
├── Cargo.toml / Trunk.toml           # Rust/WASM crate configuration
├── build-wasm.sh                     # Reproducible standalone/bindgen build & verification script
├── server.js                         # Hardened Express server (socket-pinned HTTPS checks)
├── netlify/functions/
│   ├── _shared.js                    # Shared IPv4/IPv6/DNS-rebinding SSRF, validation, limiter
│   ├── connection.js                 # GET /api/connection
│   ├── ping.js                       # GET /api/ping (HTTP probes, explicitly isIcmp: false)
│   ├── http-check.js                 # GET /api/http-check (pre-flight DNS validation)
│   ├── dns-check.js                  # GET /api/dns-check (allowlisted DoH A/AAAA)
│   ├── speed-download.js             # GET /api/speedtest/download (5 MB cap on Netlify)
│   └── speed-upload.js               # POST /api/speedtest/upload (verified byte count)
├── netlify.toml / _headers           # Netlify build, redirects, CSP, HSTS, MIME & cache rules
├── sw.js / service-worker.js         # Offline-first SW (aether-offline-v7) + upgrade shim
├── manifest.webmanifest              # Active Web App Manifest (/manifest.json aliased on Express)
├── tests/run-all.mjs                 # Automated security, API, WASM, SW, IDB & engine tests
└── package.json                      # dev, start, test, build, build:wasm, lint
```

## 4. Technology Stack
- **Runtime**: Node.js 22+ (`"type": "module"`), Express `^4.21.2` (zero other runtime npm dependencies).
- **Frontend**: Vanilla ES2022+, Canvas 2D, IndexedDB v2, Service Worker API, WebAssembly API.
- **Rust Core**: Rust 2021 edition, `wasm32-unknown-unknown` target (standalone binary retained in `wasm/aether_core.wasm`).
- **Testing**: Built-in Node.js assertions (`node tests/run-all.mjs`), `node --check` syntax linting.

## 5. Installation
```bash
npm install
```

## 6. Development Instructions
```bash
npm run dev      # Starts Express + static app on http://0.0.0.0:3000
npm run lint     # Runs node --check on all JS files (app, SW, server, functions, tests)
npm test         # Runs the 17-suite automated verification suite
npm run build    # Runs lint check and confirms offline-ready bundle status
```
Open `http://127.0.0.1:3000` in your browser. Reload once after upgrades so the versioned `?v=7` assets and `aether-offline-v7` Service Worker take over cleanly.

## 7. Environment Variables
| Variable | Runtime | Default | Purpose |
|---|---|---|---|
| `PORT` | Express | `3000` | HTTP listen port on `0.0.0.0`. |
| `TRUST_PROXY` | Express | `false` | Safe proxy trust setting (`false`, `loopback`, `linklocal`, `uniquelocal`, hop count `1`–`5`, or comma-separated valid IP/CIDRs). Unrestricted `true` is rejected. |
| `TRUST_X_FORWARDED_FOR` | Netlify Functions | `false` | When `true`, allows rightmost valid IP fallback from `x-forwarded-for` if `x-nf-client-connection-ip` is absent. |
| `ALLOWED_ORIGINS` | Both | *(empty)* | Optional comma-separated origins allowed for CORS responses. |

No API keys or secrets are required or embedded.

## 8. API Documentation
All routes return `Cache-Control: no-store` and never return stack traces. Rate-limited responses include `Retry-After`.

| Method & Path | Query / Body | Notes |
|---|---|---|
| `GET /api/connection` | — | Returns client IP (proxy-safe), `isPrivate`, `runtime`, `ssrfMode`, `rateLimitMode`, allowlisted `targets`, and `dohProviders`. |
| `GET /api/ping` | `target` (`echo`, `8.8.8.8`, `1.1.1.1`, `quad9`, `gstatic`, `example.com`), `timeout` (250–10000 ms) | HTTP/HTTPS reachability probe (`probeKind: "http"`, `isIcmp: false`). Rejects array/unknown targets with `400`. |
| `GET /api/http-check` | `url` (public HTTPS port 443), `timeout` (500–10000 ms) | SSRF-hardened check with manual redirects (max `3`), `HEAD` → `405` → `GET` fallback, and response size cap. Express uses socket-pinned DNS (`socket-pinned-dns`); Netlify uses pre-flight DNS (`preflight-dns`). |
| `GET /api/dns-check` | `provider` (`cloudflare`, `google`, `quad9`), `name` (public domain), `type` (`A` or `AAAA`) | Allowlisted DoH JSON lookup. Explicitly distinguishes `dohHttpLatencyMs` from OS system DNS. Validates JSON schema strictly. |
| `GET /api/speedtest/download` | `size` (`512kb`, `1mb`, `5mb`, `10mb` on Express; max `5mb` on Netlify) | Streams incompressible random bytes with `Content-Encoding: identity` and `X-Payload-Bytes`. |
| `POST /api/speedtest/upload` | `application/octet-stream` body (max `12 MB` Express / `5 MB` Netlify) | Returns verified `bytes`, `serverReceiveMs`/`serverProcessMs`, `mbps: null`, and `timingSource: "client-required"`. The browser computes true upload throughput from `xhr.upload.onload`. |

## 9. WASM Build Instructions
The frontend loads `/wasm/aether_core.wasm` directly with zero imports (`WebAssembly.instantiateStreaming(resp, {})`).

```bash
# Default standalone build (verifies 0 imports and all 4 required exports before copying)
npm run build:wasm

# Optional wasm-bindgen package (outputs to pkg/, does NOT overwrite standalone wasm/aether_core.wasm)
bash build-wasm.sh bindgen
```
Required exported functions: `compute_stability`, `compute_jitter`, `compute_mbps`, `compute_loss_pct`.
If Rust (`cargo`) is not installed, `build-wasm.sh` exits safely without modifying the existing verified `wasm/aether_core.wasm` binary.

## 10. Testing Instructions
```bash
npm run lint
npm test
```
`tests/run-all.mjs` runs 17 automated suites covering strict IPv4/IPv6/IPv4-mapped IPv6 parsing, DNS rebinding, redirect-to-private & redirect-loop blocking, proxy-trust spoofing resistance, fixed-window rate limits + `Retry-After`, strict CSP, private file blocking, every Express and Netlify Function endpoint (including timeouts, `405` fallback, `502`, malformed DoH JSON, and oversized uploads), WASM binary verification, guarded runtime wrappers, IndexedDB backup validation, Service Worker cache isolation, diagnostic engines, CSV formula escaping, and static XSS audits.

## 11. Deployment Instructions
### Express (Node.js 22+)
1. Set `PORT` and (when behind a trusted reverse proxy) `TRUST_PROXY` (e.g., `1` or `loopback`) and optional `ALLOWED_ORIGINS`.
2. Start with `npm start`.
3. Terminate TLS at your reverse proxy so `req.secure` triggers `Strict-Transport-Security`.

### Netlify (Static + Functions)
1. Deploy the repository root (`publish = "."`, build command `npm run lint && npm test`, functions directory `netlify/functions`).
2. `netlify.toml` redirects `/api/*` to `/.netlify/functions/*`, blocks `/server.js`, `/package.json`, `/Cargo.toml`, `/netlify/*`, `/src/*`, and `/tests/*`, and sets CSP, HSTS, CORP, Wasm MIME, and SW `no-cache` headers.
3. Optional: point the frontend's **Settings → API Base URL** to a standalone Express host if you need `10 MB` upload/download tests or socket-pinned HTTPS checks.

## 12. Security Architecture
- **SSRF & DNS Rebinding**: Strict URL normalization (HTTPS port 443 only, no credentials, no control chars), canonical IPv4/IPv6/IPv4-mapped/6to4/Teredo/NAT64/CGNAT/metadata blocking, obfuscated numeric IP rejection, and mandatory DNS resolution checks before every hop. **Express** pins TCP sockets to the pre-validated IP address; **Netlify Functions** perform pre-flight DNS validation + manual redirect re-validation (documented limitation of serverless `fetch()`).
- **Proxy Trust**: Express defaults `trust proxy` to `false`; Netlify Functions prefer `x-nf-client-connection-ip` and ignore `x-forwarded-for` unless `TRUST_X_FORWARDED_FOR=true`.
- **Content Security Policy**: Strict `script-src 'self' 'wasm-unsafe-eval'` with zero inline `<script>` tags and zero inline event handlers. `style-src 'self' 'unsafe-inline'` remains for the single-file HUD styles.
- **Rate Limiting**: Bounded in-memory **fixed-window** per-instance limiter (`MAX_RATE_BUCKETS = 5000`, oldest-key eviction, `Retry-After` headers). Not distributed and not sliding-window; configure CDN/edge rate limits for multi-instance production deployments.
- **DOM & Export Safety**: Zero `innerHTML`/`eval` sinks, CSV formula-injection escaping, prototype-pollution guards in backup imports, and Service Worker cache cleanup strictly scoped to `aether-offline-*`.

## 13. Known Limitations
- **Browser APIs**: No raw ICMP ping, traceroute, OS DNS settings, Wi-Fi SSID/signal strength, LAN/MAC discovery, router metrics, or other-app traffic inspection.
- **Background Monitoring**: iPadOS/Safari suspends closed PWAs; website monitors run only while the app is open unless backed by an external scheduler.
- **Serverless Trade-offs**: Netlify Functions cap single request/response bodies at `5 MB` and cannot pin sockets across DNS lookup and `fetch()`.
- **Rate Limiter Scope**: In-memory fixed-window limiting resets on restart and is not shared across multiple server instances.
- **WASM Rebuild in Containers Without Rust**: The existing 365-byte `wasm/aether_core.wasm` binary returns `NaN` on raw `NaN` inputs; `js/aether-runtime.js` guards all inputs before calling WASM, and `src/telemetry.rs` contains the matching Rust guards for the next external rebuild.
- **Device QA**: Automated tests run in Node.js; physical device testing on iPadOS Safari, iOS Safari, Android Chrome, and Firefox should be performed before wide distribution.

## 14. Troubleshooting
- **Seeing stale runtime errors after an upgrade** (e.g., `DB.getAll is not a function`): Reload once so `?v=7` assets bypass any older cache and `aether-offline-v7` activates. You can also click **Refresh Cache** in the HUD.
- **10 MB speed test fails on Netlify**: Netlify Functions cap payloads at `5 MB`. Select `512 KB`, `1 MB`, or `5 MB`, or configure **Settings → API Base URL** to a standalone Express host.
- **Reverse proxy shows `127.0.0.1` for every client**: Set `TRUST_PROXY=loopback` or the exact hop count (e.g., `TRUST_PROXY=1`) in your Express host environment.
- **Cross-origin API requests blocked**: Add the frontend origin to `ALLOWED_ORIGINS` (comma-separated HTTPS origins).
