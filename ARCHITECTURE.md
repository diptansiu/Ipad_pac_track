# ARCHITECTURE.md — AETHER // NET-HUD

## High-Level Architecture
AETHER // NET-HUD is a dual-runtime, offline-first Progressive Web App (PWA):
1. **Browser Client (`index.html`, `css/*`, `js/*`, `wasm/*`, `sw.js`)**
   - 9 modular views (`HUD`, `SPEED`, `TARGETS`, `CHARTS`, `DIAG`, `MONITORS`, `LOGS`, `REPORTS`, `SETTINGS`) rendered with zero `innerHTML`, zero external CDNs, and zero inline `<script>` tags.
   - `js/aether-runtime.js`: Loads `/wasm/aether_core.wasm` (zero imports, finite/non-negative guarded JS wrappers + identical JS fallback), manages configurable HTTPS API origin (`ApiConfig`), IndexedDB v2 (`aether_net_db`, 12 stores), and Service Worker lifecycle (`OfflineCache`).
   - `js/aod-engines.js`: Pure zero-DOM engines (`QualityEngine`, `DiagnosticsEngine`, `BufferbloatEngine`, `AlertEngine`, `ReportEngine`, `PrivacyEngine`).
   - `js/aod-views.js`: Extended view rendering, CRUD forms, foreground 30s monitor scheduler (with `AbortController` timeouts), alert toast & optional `Notification` API.
   - `js/aether-app.js`: Core HUD telemetry loop, canvas visualizations, client-side upload/download timing (`xhr.upload.onload`), log rendering, and offline cache controls.
   - `sw.js`: Service Worker `aether-offline-v7` strictly scoped to `aether-offline-*` cache prefix; bypasses `/api/*` and `/.netlify/functions/*`; network-first with cache fallback for HTML/JS/CSS; cache-first for Wasm/fonts/icons.

2. **Shared Backend Security Core (`netlify/functions/_shared.js`)**
   - Single source of truth for allowlists (`PING_TARGETS`, `DOH_ENDPOINTS`, `SPEED_SIZES`), strict IPv4/IPv6/mapped-IPv6 parsing, DNS validation (`resolveAndValidatePublicHost`), input validators, `parseTrustProxy`, `buildCspHeader`, CORS headers, and bounded fixed-window in-memory rate limiting (`checkRate`).

3. **Express Runtime (`server.js`)**
   - Serves allowlisted static assets (`PUBLIC_FILES`) with Brotli/Gzip compression, weak `ETag`/`304`, strict CSP, HSTS (when `req.secure`), CORP, and `Permissions-Policy`.
   - `/api/http-check` uses `pinnedHttpsRequest()` (`node:https` custom `lookup`) to **pin outbound TCP sockets to the DNS-validated public IP**, preventing DNS rebinding.
   - Supports full `10 MB` downloads and `12 MB` uploads; exports `createApp()` for isolated ephemeral-port integration testing.

4. **Netlify Serverless Runtime (`netlify/functions/*.js`, `netlify.toml`, `_headers`)**
   - Mirrors every Express API route via `/api/*` → `/.netlify/functions/*` redirects (`esbuild` bundler).
   - Caps single-body payloads at `5 MB` (Netlify limit).
   - Performs pre-flight DNS validation on every redirect hop (`fetch()` cannot pin TCP sockets on serverless platforms; documented honestly).

## Data Flow & Privacy
- Telemetry records stay locally in IndexedDB v2 (`settings`, `history`, `probes`, `speeds`, `targets`, `profiles`, `alerts`, `monitors`, `monitorResults`, `dnsHistory`, `logs`, `syncQueue`).
- Public IP lookups are strictly opt-in (auto `api.ipify.org` removed).
- Source badges (`LIVE`, `SIMULATED`, `CACHED`, `UNAVAILABLE`) appear throughout the HUD and exports.
- Uploads return verified `bytes` and `mbps: null` from both backends; throughput is always calculated client-side from the browser's transmission lifecycle.
