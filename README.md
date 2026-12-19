# AOD Network Tracker (AETHER // NET-HUD)

Offline-first Internet diagnostics, monitoring, history, and reporting Progressive Web App (PWA) designed for iPadOS, mobile, and desktop browsers.

## Quick Start (Local Development)

```bash
npm install
npm run dev       # Starts Express server on http://0.0.0.0:3000
npm run lint      # Syntax-checks server, SW, frontend modules, and Netlify Functions
npm run build     # Verifies offline-first Wasm bundle
```

## Netlify Deployment

Netlify publishes static files and does **not** run `server.js` directly. This repository includes matching **Netlify Functions** under `netlify/functions/` and explicit `/api/*` redirects in `netlify.toml`.

```bash
npm i -g netlify-cli
netlify dev       # Emulate static site + Netlify Functions locally
netlify deploy --prod
```

### API Base URL Configuration

- **Same-origin (default)**: Works automatically on both local Express (`npm run dev`) and Netlify (`netlify.toml` redirects `/api/*` to `/.netlify/functions/*`).
- **External Node Host (optional)**: Open **SETTINGS -> API Endpoint** and enter an HTTPS origin (e.g., Render, Railway, Fly.io running `server.js`), or set `window.AOD_API_BASE` before boot.

### Environment Variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | Port for local `server.js` |
| `ALLOWED_ORIGINS` | No | *(empty)* | Comma-separated CORS origins allowed to call Netlify Functions cross-origin |

## API Surface (Shared Security Module)

Both `server.js` and `netlify/functions/*` share `netlify/functions/_shared.js` for target allowlisting, SSRF validation, rate limiting, timeouts, and structured JSON errors:

- `GET /api/connection` — Client IP (local metadata only, no third-party lookup), allowlisted targets, DoH providers
- `GET /api/ping?target=<key>&timeout=<ms>` — Allowlisted targets (`echo`, `8.8.8.8`, `1.1.1.1`, `quad9`, `gstatic`, `example.com`)
- `GET /api/speedtest/download?size=512kb|1mb|5mb|10mb` — Uncompressed incompressible random bytes (`5mb` max on Netlify Functions)
- `POST /api/speedtest/upload` — Measures upload bytes/duration/Mbps (`12MB` max on Express, `5MB` max on Netlify Functions)
- `GET /api/http-check?url=<https-url>&timeout=<ms>` — SSRF-protected HTTPS check with manual redirect validation (max 3 redirects, private/loopback/link-local/internal hosts blocked)
- `GET /api/dns-check?provider=cloudflare|google|quad9&name=<domain>&type=A|AAAA` — Allowlisted DoH endpoint query

## Architecture & Key Files

```text
/
├── index.html                        # Core HUD shell, canvas telemetry, and view layout
├── css/fonts.css                     # Self-hosted variable webfonts (zero CDN dependency)
├── css/aod-modules.css               # Modular styles for all 9 sections & 44px touch targets
├── js/aether-runtime.js              # Wasm loader, ApiConfig, IndexedDB v2, SW cache controller
├── js/aod-engines.js                 # Quality, Diagnostics (13 rules), Bufferbloat, Alerts, Reports, Privacy
├── js/aod-views.js                   # Controllers for SPEED, TARGETS, CHARTS, DIAG, MONITORS, REPORTS, SETTINGS
├── wasm/aether_core.wasm             # Standards-compliant Wasm 1.0 telemetry math core
├── sw.js / service-worker.js         # Offline-first service worker (cache version: aether-offline-v5)
├── server.js                         # Local Express server (Brotli/Gzip, ETag, SSRF-safe APIs)
├── netlify.toml / _headers           # Netlify Functions bundling, /api/* redirects, Wasm MIME headers
└── netlify/functions/
    ├── _shared.js                    # Allowlists, SSRF protection, rate limits, CORS helpers
    ├── connection.js
    ├── ping.js
    ├── speed-download.js
    ├── speed-upload.js
    ├── http-check.js
    └── dns-check.js
```

## IndexedDB v2 Schema (`aether_net_db`)

Upgrades non-destructively from v1 (`settings`, `history`) to v2 adding:
`probes`, `speeds`, `targets`, `profiles`, `alerts`, `monitors`, `monitorResults`, `dnsHistory`, `logs`, and `syncQueue`.

Users can adjust retention days / max records, export full JSON backups, and import backups offline from **SETTINGS**.

## Source Labeling & Privacy

- Every result is explicitly labeled as **`LIVE`**, **`SIMULATED`**, **`CACHED`**, or **`UNAVAILABLE`**.
- **Public IP geolocation lookup is strictly opt-in** inside **DIAG -> Opt-In Privacy & IP Inspector** and is never queried or stored by default.
- Zero third-party analytics, trackers, or external font CDNs.

## Browser Limitations (Honest Capability Matrix)

Browsers can measure HTTP/HTTPS response timing, throughput against the active API, DoH HTTPS endpoints, IndexedDB history, offline caches, and foreground uptime checks. The following require additional infrastructure and are explicitly labeled inside the app:

- True ICMP ping to arbitrary IPs (`Not available in this browser`)
- Traditional traceroute (`Requires local agent`)
- OS system DNS configuration & Wi-Fi SSID/signal on iPadOS (`Not available in this browser`)
- MAC address, LAN device discovery, router config, per-device quotas (`Requires router integration`)
- 24/7 background uptime checks and closed-app push notifications (`Requires backend`)

## Security Protections

- Strict target allowlisting for `/api/ping` and `/api/dns-check`
- HTTPS-only, port-443-only, no-credentials SSRF blocker for `/api/http-check` rejecting loopback, private (`10.*`, `172.16-31.*`, `192.168.*`), link-local (`169.254.*`), CGNAT (`100.64-127.*`), obfuscated numeric IPs, IPv6 private ranges, and internal domains (`*.local`, `*.internal`)
- Manual redirect validation (max 3 hops) — never exposes response bodies or internal headers
- Per-IP sliding-window rate limiting and payload size caps
- Zero `innerHTML` sinks in application DOM rendering; CSV formula-injection escaping
