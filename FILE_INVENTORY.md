# FILE_INVENTORY.md — AETHER // NET-HUD

Generated from live workspace scan (excluding `node_modules/`, `.aistudio/`, `.git/`).

- **Total source/asset files before report generation**: 42
- **Runtime npm dependencies**: 1 (`express ^4.21.2`)
- **Removed obsolete files**: `manifest.json` (superseded by `manifest.webmanifest`, aliased in `server.js`), `generate.sh` (legacy ImageMagick script with old colors)

## Complete File Inventory

| Path | Bytes | Role |
|---|---:|---|
| `_headers` | 936 | Netlify static security, CSP, HSTS, CORP, Wasm MIME, and SW cache headers |
| `build-wasm.sh` | 2,404 | Standalone/bindgen Rust-to-WASM build script with zero-import export verifier |
| `bun.lock` | 13,874 | Lockfile (audited: 67 packages, 0 vulnerabilities) |
| `Cargo.toml` | 327 | Rust crate manifest (`aether-net-hud`) |
| `css/aod-modules.css` | 9,855 | Modular glassmorphism styles for all 9 views, print & accessibility |
| `css/fonts.css` | 361 | Self-hosted `@font-face` declarations |
| `fonts/jetbrains-mono-latin.woff2` | 31,340 | Bundled JetBrains Mono font |
| `fonts/space-grotesk-latin.woff2` | 22,320 | Bundled Space Grotesk font |
| `icon.svg` | 1,607 | Vector app icon |
| `icons/apple-touch-icon.png` | 9,017 | iOS/iPadOS Home Screen icon |
| `icons/pwa-192x192.png` | 9,813 | PWA icon (192x192) |
| `icons/pwa-512x512.png` | 28,752 | PWA icon (512x512) |
| `icons/pwa-maskable-512x512.png` | 27,290 | Maskable PWA icon (512x512) |
| `index.html` | 83,571 | App shell & 9 modular views (0 inline `<script>`, 0 inline handlers) |
| `js/aether-app.js` | 86,305 | Core HUD telemetry, charts, upload timing & lifecycle controller |
| `js/aether-runtime.js` | 21,454 | WASM loader, `ApiConfig`, IndexedDB v2 store, SW controller |
| `js/aod-engines.js` | 37,295 | Pure engines (quality, diagnostics, bufferbloat, alerts, reports, privacy) |
| `js/aod-views.js` | 67,338 | Zero-`innerHTML` controller for extended views & foreground monitor scheduler |
| `manifest.webmanifest` | 887 | Active Web App Manifest |
| `metadata.json` | 266 | Platform applet metadata (preserved untouched) |
| `netlify/functions/_shared.js` | 20,634 | Shared IPv4/IPv6/DNS SSRF, validation, CSP, proxy trust & fixed-window rate limiter |
| `netlify/functions/connection.js` | 1,058 | `GET /api/connection` Netlify Function |
| `netlify/functions/dns-check.js` | 5,368 | `GET /api/dns-check` Netlify Function (DoH A/AAAA, 64 KB cap) |
| `netlify/functions/http-check.js` | 6,057 | `GET /api/http-check` Netlify Function (pre-flight DNS, max 3 redirects) |
| `netlify/functions/ping.js` | 3,250 | `GET /api/ping` Netlify Function (allowlisted HTTP probe, `isIcmp: false`) |
| `netlify/functions/speed-download.js` | 2,022 | `GET /api/speedtest/download` Netlify Function (5 MB cap) |
| `netlify/functions/speed-upload.js` | 1,820 | `POST /api/speedtest/upload` Netlify Function (verified bytes, `mbps: null`) |
| `netlify.toml` | 2,677 | Netlify build, functions, API redirects, private-path blocks & headers |
| `package.json` | 1,046 | npm scripts (`dev`, `start`, `test`, `build`, `build:wasm`, `lint`) & deps |
| `PROGRESS.md` | 5,734 | Persistent lifecycle progress tracker |
| `public/assets/aistudio/...` | 133,130 | Two preserved user-attached reference files (untouched) |
| `README.md` | 13,435 | Complete 14-section project documentation |
| `robots.txt` | 157 | Crawler disallow rules |
| `server.js` | 28,920 | Hardened Express server (socket-pinned HTTPS checks, strict CSP, `PUBLIC_FILES`) |
| `service-worker.js` | 111 | Upgrade shim calling `importScripts('/sw.js')` |
| `src/lib.rs` | 976 | Rust `wasm-bindgen` bindings |
| `src/telemetry.rs` | 3,215 | Pure Rust telemetry math engine + unit tests |
| `sw.js` | 6,165 | Offline-first Service Worker (`aether-offline-v7`, prefix-isolated) |
| `tests/run-all.mjs` | 29,010 | Automated 17-suite security, API, WASM, SW, IDB & engine test runner |
| `Trunk.toml` | 438 | Optional Trunk configuration |
| `wasm/aether_core.wasm` | 365 | Verified standalone zero-import WebAssembly binary |
