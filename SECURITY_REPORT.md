# SECURITY_REPORT.md — AETHER // NET-HUD

## Threat Model Summary
- **Untrusted entry points**: Query parameters (`url`, `target`, `timeout`, `provider`, `name`, `type`, `size`), `POST /api/speedtest/upload` bodies, HTTP redirect `Location` headers, `X-Forwarded-For` / `Origin` headers, imported JSON backup files, upstream DoH JSON responses.
- **Trust boundaries**: Browser ↔ Express / Netlify Functions ↔ public HTTPS targets / allowlisted DoH endpoints; browser local IndexedDB v2 & Service Worker cache.
- **Sensitive paths**: Outbound HTTP/DNS requests, dynamic DOM rendering, CSV report export, static file serving, client IP rate-limiting keys.

## Implemented Safeguards
1. **SSRF & DNS-Rebinding Protection** (`netlify/functions/_shared.js`, `server.js`, `netlify/functions/http-check.js`):
   - HTTPS-only, port `443` only, rejects embedded credentials, control chars, URLs >512 chars, single-label hosts, internal suffixes (`.localhost`, `.local`, `.internal`, `.arpa`, `.home.arpa`, `.localdomain`), and cloud metadata hosts.
   - Strict byte-level IPv4/IPv6 parsing blocking `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`, `::`, `::1`, `::/96`, `::ffff:0:0/96` (validating embedded IPv4), `::ffff:0:0:0/96`, `64:ff9b::/96`, `0100::/64`, `2001::/32`, `2001:2::/48`, `2001:db8::/32`, `2002::/16` (validating embedded IPv4), `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`, and zone-indexed IPv6.
   - Rejects octal/hex/short obfuscated IPv4 (`0177.0.0.1`, `127.1`, `2130706433`, `0x7f000001`).
   - Resolves DNS and checks **every** returned IP before connecting; re-validates every redirect hop (max `3` redirects, explicit error on exhaustion, blocks protocol-relative `//127.0.0.1` and `http://` downgrades).
   - Express uses `pinnedHttpsRequest()` to pin the TCP socket to the validated public IP. Netlify Functions perform pre-flight DNS validation (serverless `fetch()` cannot pin TCP sockets — documented limit).
2. **Proxy Trust & Header Spoofing**:
   - `parseTrustProxy()` defaults Express `trust proxy` to `false` and rejects unrestricted `true`; accepts only `loopback`, `linklocal`, `uniquelocal`, hop counts `1..5`, or validated IP/CIDR lists.
   - Netlify Functions trust `x-nf-client-connection-ip` first and ignore `x-forwarded-for` unless `TRUST_X_FORWARDED_FOR=true`.
3. **Security Headers & CSP**:
   - `Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'` (plus `frame-ancestors 'self'` in Netlify configs).
   - `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`, and `Strict-Transport-Security` (HTTPS / Netlify).
4. **Rate Limiting**:
   - Bounded fixed-window in-memory limiter (`MAX_RATE_BUCKETS = 5000`, expired + oldest-entry eviction, `Retry-After` on `429`). Honestly documented as per-instance fixed-window (not distributed, not sliding-window).
5. **Input, Output, DOM & Storage Security**:
   - Strict rejection of duplicate array query params (`400`), strict DNS record types (`A`/`AAAA`), 64 KB DoH JSON body cap, `12 MB`/`5 MB` upload caps, global Express error handler suppressing stack traces.
   - Zero `innerHTML`/`outerHTML`/`document.write`/`insertAdjacentHTML`/`eval`, zero inline `<script>` or event handlers, CSV formula-injection escaping, IndexedDB backup schema & prototype-pollution guards (`__proto__`, `constructor`, `prototype`), and prefix-isolated Service Worker cache cleanup (`aether-offline-*`).
   - `bun audit`: 0 vulnerabilities across 67 packages. Secret scan: `NO_SECRETS_FOUND`.

## Remaining Risks (Documented)
- **Serverless DNS pinning**: Netlify Functions cannot pin sockets between pre-flight DNS validation and `fetch()`. Prefer standalone Express when strict socket-level DNS-rebinding defense is required.
- **Distributed rate limiting**: Add CDN/edge rate limiting (e.g. Cloudflare, Netlify edge rules, reverse proxy) for multi-instance production deployments.
- **Inline styles CSP**: `style-src 'self' 'unsafe-inline'` remains to support the existing HUD styles inside `index.html`.
