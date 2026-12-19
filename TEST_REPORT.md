# TEST_REPORT.md — Automated Test & Verification Summary

## Executed Commands & Results
| Command | Result | Details |
|---|---|---|
| `npm run lint` | **PASS** (exit 0) | `node --check` passed on all 14 JS files (`server.js`, `sw.js`, `js/aether-runtime.js`, `js/aod-engines.js`, `js/aod-views.js`, `js/aether-app.js`, `tests/run-all.mjs`, all 7 files in `netlify/functions/`). |
| `npm run build` | **PASS** (exit 0) | Ran `npm run lint` and confirmed offline-ready Wasm bundle status. |
| `npm test` | **PASS** (exit 0) | `17 passed, 0 failed (total 17)` via `node tests/run-all.mjs`. |
| `bun audit` | **PASS** (exit 0) | `No vulnerabilities found (checked 67 packages) [132.00ms]`. |
| Secret scan (`grep`) | **PASS** | `NO_SECRETS_FOUND`. |
| Live Express smoke test (`127.0.0.1:3000`) | **PASS** | Strict CSP header, `?v=7` assets `200`, private files `404`, proxy spoof ignored, `isIcmp: false`, honest upload `mbps: null`. |

## Automated Test Suite Coverage (`tests/run-all.mjs`)
1. IPv4 strict parser rejects octal/hex/shorthand/overflow — **PASS**
2. `isPrivateOrLoopbackIp` blocks 43 private/loopback/metadata/reserved IPv4 & IPv6 cases and allows 8 public cases — **PASS**
3. `parseIpv6ToBytes` rejects zone IDs and malformed literals — **PASS**
4. `isBlockedHostname` & `validatePublicHttpsUrl` reject 25 URL bypasses — **PASS**
5. `resolveAndValidatePublicHost` blocks DNS rebinding & mixed `[public, private]` answers — **PASS**
6. `parseTrustProxy` defaults to `false`, rejects unrestricted `true` and invalid bare numbers (`'99'`) — **PASS**
7. `getClientIpFromHeaders` ignores spoofed `X-Forwarded-For` unless opted in — **PASS**
8. `validateDomainName` & `validateDnsType` enforce strict inputs (`A`/`AAAA` only) — **PASS**
9. `checkRate` enforces fixed window, `Retry-After`, and bounded memory — **PASS**
10. `buildCspHeader` enforces `script-src 'self' 'wasm-unsafe-eval'` without `'unsafe-inline'` — **PASS**
11. Express integration: headers, spoof resistance, private file `404`s, DNS rebinding, protocol-relative/downgrade/private/loop redirects, `405` fallback, `502`, timeout, duplicate array param `400`, malformed DoH JSON, download, honest upload, and `429` + `Retry-After` — **PASS**
12. Netlify Functions: `connection`, `ping`, `speed-download`, `speed-upload` (`5 MB` cap), `http-check` (rebinding & redirect loop), `dns-check` (invalid type & oversized 70 KB DoH response) — **PASS**
13. WASM binary exports & reference math cases (365 B, 0 imports, 4 exports) — **PASS**
14. `aether-runtime.js` WASM wrapper `NaN`/negative guards + IndexedDB backup validation (`schemaVersion` + `__proto__` rejection) — **PASS**
15. `sw.js` cache-isolation proof (preserves `unrelated-other-app-v1` on `activate` and `CLEAR_CACHE`) — **PASS**
16. `js/aod-engines.js` quality (7 cases), diagnostics, bufferbloat (`A+`/`F`), alerts (9/10 fired + cooldown), CSV formula-injection escaping — **PASS**
17. Static security audit: zero inline `<script>`, zero inline event handlers, zero `innerHTML`/`outerHTML`/`document.write`/`insertAdjacentHTML`/`eval`/`api.ipify.org`/Google Fonts CDN — **PASS**

## Tests NOT Executed in This Container
- **Rust unit tests (`cargo test`)**: `rustc`/`cargo` not installed.
- **Netlify CLI emulation (`netlify dev`)**: `netlify-cli` not installed.
- **Automated headless browser / real-device QA**: Playwright/Chromium/iPadOS Safari/iOS Safari/Android Chrome/Firefox are not available in this container.
