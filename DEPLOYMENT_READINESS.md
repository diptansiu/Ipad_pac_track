# DEPLOYMENT_READINESS.md — Express & Netlify Evaluation

## Overall Readiness Classification
- **Development ready**: **YES** (verified live on `127.0.0.1:3000`).
- **Testing ready**: **YES** (`npm test` 17/17, `npm run lint` 14 files, `bun audit` 0 vulnerabilities).
- **Deployment ready (staging / controlled production)**: **YES**, with the documented configurations and platform limits below.
- **Unattended high-scale public production ready**: **WITH CONDITIONS** — add shared CDN/edge rate limiting, run real-device browser QA (iPadOS Safari, iOS Safari, Android Chrome, Firefox), and choose standalone Express if strict socket-level DNS pinning is required on `/api/http-check`.

## Express Deployment (Node.js 22+)
- **Start command**: `npm start` (`node server.js`, binds `0.0.0.0:$PORT`).
- **Environment variables** (see `.env.example`):
  - `PORT` (default `3000`).
  - `TRUST_PROXY` (default `false`; set to `loopback`, `1`, or explicit proxy IP/CIDR when behind a reverse proxy).
  - `ALLOWED_ORIGINS` (optional comma-separated HTTPS origins for CORS).
- **TLS**: Terminate HTTPS at reverse proxy so `req.secure` triggers `Strict-Transport-Security`.
- **Capabilities**: Full `10 MB` downloads / `12 MB` uploads, Brotli/Gzip compression, weak `ETag`/`304`, socket-pinned DNS-rebinding defense on `/api/http-check`, strict `PUBLIC_FILES` allowlist blocking all `.md`, `.env*`, server, source, and test files (`404`).

## Netlify Deployment (Static + Functions)
- **Build configuration** (`netlify.toml`): `publish = "."`, `command = "npm run lint && npm test"`, `functions.directory = "netlify/functions"`, `node_bundler = "esbuild"`.
- **API routing**: `/api/connection`, `/api/ping`, `/api/speedtest/download`, `/api/speedtest/upload`, `/api/http-check`, `/api/dns-check` mapped to `/.netlify/functions/*` before the SPA fallback.
- **Blocked static paths**: `/server.js`, `/package.json`, `/Cargo.toml`, `/netlify/*`, `/src/*`, `/tests/*`, `/.env*`, and `/*.md` return `404`.
- **Security headers**: CSP (`script-src 'self' 'wasm-unsafe-eval'`, `frame-ancestors 'self'`), HSTS, CORP, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, Wasm MIME, and SW `no-cache`.
- **Serverless limits**: `5 MB` max payload (`10mb` returns structured `400` / `413`); pre-flight DNS validation only (`fetch()` cannot pin TCP sockets).
- **Optional environment variables**: `TRUST_X_FORWARDED_FOR` (default `false`), `ALLOWED_ORIGINS` (empty).
- **Deploy commands** (NOT executed in this container; requires authorization and `netlify-cli`):
  - Local emulation: `npx netlify-cli dev`
  - Production deploy: `npx netlify-cli deploy --prod`

No public deployment was performed. No paid infrastructure was created.
