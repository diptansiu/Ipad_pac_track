import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import path from 'path';
import zlib from 'zlib';
import { performance } from 'perf_hooks';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  PING_TARGETS,
  DOH_ENDPOINTS,
  SPEED_SIZES,
  MAX_UPLOAD_BYTES,
  MAX_HTTP_CHECK_REDIRECTS,
  MAX_HTTP_CHECK_RESPONSE_BYTES,
  checkRate,
  clampTimeout,
  buildCspHeader,
  getCorsHeaders,
  getSingleQueryParam,
  isPrivateOrLoopbackIp,
  isValidIpLiteral,
  parseTrustProxy,
  resolveAndValidatePublicHost,
  validateDnsType,
  validateDomainName,
  validatePublicHttpsUrl,
} from './netlify/functions/_shared.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const CHUNK_SIZE = 64 * 1024;
const RANDOM_CHUNK = crypto.randomBytes(CHUNK_SIZE);
const CSP_VALUE = buildCspHeader();
const TRUST_PROXY_SETTING = parseTrustProxy(process.env.TRUST_PROXY);

function getClientIp(req) {
  const raw = req.ip || req.socket?.remoteAddress || '';
  const clean = String(raw).replace(/^::ffff:/i, '').trim();
  return isValidIpLiteral(clean) ? clean : '';
}

/**
 * Perform a single HTTPS request with the TCP socket PINNED to a pre-validated
 * public IP address (preventing DNS rebinding between validation and connect).
 */
export function pinnedHttpsRequest(parsedUrl, pinnedAddr, { method = 'HEAD', timeoutMs = 5000, maxBytes = MAX_HTTP_CHECK_RESPONSE_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsedUrl.hostname,
        port: 443,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method,
        servername: parsedUrl.hostname.replace(/^\[|\]$/g, ''), // TLS SNI
        headers: {
          Host: parsedUrl.host,
          'User-Agent': 'AETHER-NetHUD-Diagnostic/1.0',
          'Cache-Control': 'no-store',
        },
        lookup: (_hostname, opts, cb) => {
          if (opts && opts.all) {
            cb(null, [{ address: pinnedAddr.address, family: pinnedAddr.family }]);
          } else {
            cb(null, pinnedAddr.address, pinnedAddr.family);
          }
        },
        timeout: timeoutMs,
      },
      (res) => {
        let seen = 0;
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
          });
        };

        if (method === 'HEAD') {
          res.resume();
          res.on('end', done);
          res.on('close', done);
          return;
        }

        // Discard body safely up to maxBytes bound for GET fallback
        res.on('data', (chunk) => {
          seen += chunk.length;
          if (seen > maxBytes) {
            res.destroy();
            done();
          }
        });
        res.on('end', done);
        res.on('close', done);
      }
    );

    const timer = setTimeout(() => {
      const err = new Error('Timeout');
      err.name = 'AbortError';
      req.destroy(err);
    }, timeoutMs);

    req.on('timeout', () => {
      const err = new Error('Timeout');
      err.name = 'AbortError';
      req.destroy(err);
    });

    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    req.on('close', () => {
      clearTimeout(timer);
    });

    req.end();
  });
}

const PUBLIC_FILES = new Map([
  ['/',                                { file: 'index.html',                         type: 'text/html; charset=utf-8' }],
  ['/index.html',                      { file: 'index.html',                         type: 'text/html; charset=utf-8' }],
  ['/manifest.webmanifest',            { file: 'manifest.webmanifest',               type: 'application/manifest+json; charset=utf-8' }],
  ['/manifest.json',                   { file: 'manifest.webmanifest',               type: 'application/manifest+json; charset=utf-8' }],
  ['/sw.js',                           { file: 'sw.js',                              type: 'application/javascript; charset=utf-8' }],
  ['/service-worker.js',               { file: 'service-worker.js',                  type: 'application/javascript; charset=utf-8' }],
  ['/icon.svg',                        { file: 'icon.svg',                           type: 'image/svg+xml' }],
  ['/robots.txt',                      { file: 'robots.txt',                         type: 'text/plain; charset=utf-8' }],
  ['/css/fonts.css',                   { file: 'css/fonts.css',                      type: 'text/css; charset=utf-8' }],
  ['/css/aod-modules.css',             { file: 'css/aod-modules.css',                type: 'text/css; charset=utf-8' }],
  ['/fonts/space-grotesk-latin.woff2', { file: 'fonts/space-grotesk-latin.woff2',    type: 'font/woff2' }],
  ['/fonts/jetbrains-mono-latin.woff2',{ file: 'fonts/jetbrains-mono-latin.woff2',   type: 'font/woff2' }],
  ['/js/aether-runtime.js',            { file: 'js/aether-runtime.js',               type: 'application/javascript; charset=utf-8' }],
  ['/js/aod-engines.js',               { file: 'js/aod-engines.js',                  type: 'application/javascript; charset=utf-8' }],
  ['/js/aod-views.js',                 { file: 'js/aod-views.js',                    type: 'application/javascript; charset=utf-8' }],
  ['/js/aether-app.js',                { file: 'js/aether-app.js',                   type: 'application/javascript; charset=utf-8' }],
  ['/wasm/aether_core.wasm',           { file: 'wasm/aether_core.wasm',              type: 'application/wasm' }],
  ['/icons/apple-touch-icon.png',      { file: 'icons/apple-touch-icon.png',         type: 'image/png' }],
  ['/icons/pwa-192x192.png',           { file: 'icons/pwa-192x192.png',              type: 'image/png' }],
  ['/icons/pwa-512x512.png',           { file: 'icons/pwa-512x512.png',              type: 'image/png' }],
  ['/icons/pwa-maskable-512x512.png',  { file: 'icons/pwa-maskable-512x512.png',     type: 'image/png' }],
]);

const COMPRESSIBLE_TYPES = /^(text\/|application\/(javascript|manifest\+json|wasm)|image\/svg\+xml)/;

export function createApp(deps = {}) {
  const app = express();
  const staticCache = new Map();
  const lookupFn = deps.lookupFn;
  const httpRequestFn = deps.httpRequestFn || pinnedHttpsRequest;
  const fetchFn = deps.fetchFn || globalThis.fetch;

  app.disable('x-powered-by');
  app.set('trust proxy', deps.trustProxy !== undefined ? deps.trustProxy : TRUST_PROXY_SETTING);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Content-Security-Policy', CSP_VALUE);
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (req.path === '/' || req.path === '/index.html' || req.path === '/sw.js' || req.path === '/service-worker.js') {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
    }
    if (req.path.startsWith('/api/')) {
      const cors = getCorsHeaders(req.headers.origin);
      for (const [k, v] of Object.entries(cors)) {
        res.setHeader(k, v);
      }
      if (req.method === 'OPTIONS') {
        return res.status(204).end();
      }
    }
    next();
  });

  app.get('/api/connection', (req, res) => {
    const ip = getClientIp(req);
    res.json({
      ok: true,
      ip: ip || null,
      isPrivate: isPrivateOrLoopbackIp(ip),
      serverTime: Date.now(),
      runtime: 'express',
      ssrfMode: 'socket-pinned-dns',
      rateLimitMode: 'fixed-window-in-memory',
      targets: Array.from(PING_TARGETS.entries()).map(([id, cfg]) => ({
        id,
        label: cfg.label,
        mode: cfg.mode,
      })),
      dohProviders: Array.from(DOH_ENDPOINTS.entries()).map(([id, cfg]) => ({
        id,
        label: cfg.label,
      })),
    });
  });

  app.get('/api/ping', async (req, res) => {
    const ip = getClientIp(req) || 'unknown';
    const rl = checkRate(`ping:${ip}`, 20, 5000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
    }

    if (Array.isArray(req.query.target) || (req.query.target !== undefined && typeof req.query.target !== 'string')) {
      return res.status(400).json({ ok: false, error: 'Invalid target parameter.' });
    }
    const rawTarget = getSingleQueryParam(req.query, 'target');
    const targetKey = (rawTarget ?? 'echo').trim().toLowerCase();
    const targetConfig = PING_TARGETS.get(targetKey);
    if (!targetConfig) {
      return res.status(400).json({
        ok: false,
        error: 'Unsupported server probe target. Use custom browser probe mode instead.',
      });
    }

    const timeoutMs = clampTimeout(getSingleQueryParam(req.query, 'timeout'), 3000, 250, 10_000);

    if (targetConfig.mode === 'echo') {
      return res.json({
        ok: true,
        target: targetKey,
        label: targetConfig.label,
        mode: 'echo',
        probeKind: 'http',
        isIcmp: false,
        source: 'LIVE',
        status: 200,
        rttMs: 0,
        serverProcessMs: 0,
        timestamp: Date.now(),
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = performance.now();

    try {
      let response = await fetchFn(targetConfig.url, {
        method: 'HEAD',
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal,
      });

      if (response.status === 405) {
        response = await fetchFn(targetConfig.url, {
          method: 'GET',
          redirect: 'error',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (response.body) {
          await response.body.cancel().catch(() => {});
        }
      }

      const rttMs = Math.max(1, Math.round(performance.now() - start));
      const healthy = response.status >= 200 && response.status < 400;

      return res.json({
        ok: healthy,
        target: targetKey,
        label: targetConfig.label,
        mode: 'server',
        probeKind: 'http',
        isIcmp: false,
        source: 'LIVE',
        status: response.status,
        rttMs,
        error: healthy ? null : `HTTP ${response.status}`,
        timestamp: Date.now(),
      });
    } catch (err) {
      const rttMs = Math.max(1, Math.round(performance.now() - start));
      const isTimeout = err && err.name === 'AbortError';
      return res.json({
        ok: false,
        target: targetKey,
        label: targetConfig.label,
        mode: 'server',
        probeKind: 'http',
        isIcmp: false,
        source: 'LIVE',
        status: null,
        rttMs,
        error: isTimeout ? 'Timeout' : 'Unreachable',
        timestamp: Date.now(),
      });
    } finally {
      clearTimeout(timer);
    }
  });

  app.get('/api/http-check', async (req, res) => {
    const ip = getClientIp(req) || 'unknown';
    const rl = checkRate(`http:${ip}`, 10, 10_000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
    }

    const rawUrl = getSingleQueryParam(req.query, 'url');
    const check = validatePublicHttpsUrl(rawUrl);
    if (!check.ok) {
      return res.status(400).json({ ok: false, error: check.error });
    }

    const timeoutMs = clampTimeout(getSingleQueryParam(req.query, 'timeout'), 5000, 500, 10_000);
    const deadline = Date.now() + timeoutMs;
    const t0 = performance.now();

    let current = check;
    let redirects = 0;

    try {
      let response;
      while (true) {
        const remainingMs = Math.max(100, deadline - Date.now());
        if (Date.now() >= deadline) {
          const timeoutErr = new Error('Timeout');
          timeoutErr.name = 'AbortError';
          throw timeoutErr;
        }

        const dnsCheck = await resolveAndValidatePublicHost(current.hostname, lookupFn);
        if (!dnsCheck.ok) {
          return res.status(redirects === 0 ? 400 : 200).json({
            ok: false,
            source: 'LIVE',
            status: null,
            finalUrl: current.url,
            redirectCount: redirects,
            totalMs: Math.max(1, Math.round(performance.now() - t0)),
            ssrfMode: 'socket-pinned-dns',
            error: redirects === 0 ? dnsCheck.error : `Blocked redirect: ${dnsCheck.error}`,
            timestamp: Date.now(),
          });
        }

        const pinnedAddr = dnsCheck.addresses[0];
        response = await httpRequestFn(current.parsed, pinnedAddr, {
          method: 'HEAD',
          timeoutMs: remainingMs,
          maxBytes: MAX_HTTP_CHECK_RESPONSE_BYTES,
        });

        if (response.status === 405) {
          const getRemaining = Math.max(100, deadline - Date.now());
          response = await httpRequestFn(current.parsed, pinnedAddr, {
            method: 'GET',
            timeoutMs: getRemaining,
            maxBytes: MAX_HTTP_CHECK_RESPONSE_BYTES,
          });
        }

        if (response.status >= 300 && response.status < 400) {
          const locHeader = response.headers.location;
          const loc = Array.isArray(locHeader) ? locHeader[0] : locHeader;
          if (!loc) break;
          if (redirects >= MAX_HTTP_CHECK_REDIRECTS) {
            return res.json({
              ok: false,
              source: 'LIVE',
              status: response.status,
              finalUrl: current.url,
              redirectCount: redirects,
              totalMs: Math.max(1, Math.round(performance.now() - t0)),
              ssrfMode: 'socket-pinned-dns',
              error: `Too many redirects (max ${MAX_HTTP_CHECK_REDIRECTS}).`,
              timestamp: Date.now(),
            });
          }
          let resolved;
          try {
            resolved = new URL(loc, current.url).toString();
          } catch {
            return res.json({
              ok: false,
              source: 'LIVE',
              status: response.status,
              finalUrl: current.url,
              redirectCount: redirects,
              totalMs: Math.max(1, Math.round(performance.now() - t0)),
              ssrfMode: 'socket-pinned-dns',
              error: 'Blocked redirect: invalid Location header.',
              timestamp: Date.now(),
            });
          }
          const nextCheck = validatePublicHttpsUrl(resolved);
          if (!nextCheck.ok) {
            return res.json({
              ok: false,
              source: 'LIVE',
              status: response.status,
              finalUrl: current.url,
              redirectCount: redirects,
              totalMs: Math.max(1, Math.round(performance.now() - t0)),
              ssrfMode: 'socket-pinned-dns',
              error: `Blocked redirect: ${nextCheck.error}`,
              timestamp: Date.now(),
            });
          }
          current = nextCheck;
          redirects += 1;
          continue;
        }
        break;
      }

      const totalMs = Math.max(1, Math.round(performance.now() - t0));
      const clHeader = response.headers['content-length'];
      const cl = clHeader !== undefined ? Number(clHeader) : NaN;
      return res.json({
        ok: response.status >= 200 && response.status < 400,
        source: 'LIVE',
        status: response.status,
        finalUrl: current.url,
        redirectCount: redirects,
        ttfbMs: totalMs,
        totalMs,
        sizeBytes: Number.isFinite(cl) && cl >= 0 ? cl : null,
        https: current.url.startsWith('https://'),
        ssrfMode: 'socket-pinned-dns',
        cacheStatus: response.headers['cf-cache-status'] || response.headers['x-cache'] || response.headers['cache-control'] || 'Not reported',
        contentType: response.headers['content-type'] || 'Unknown',
        server: response.headers['server'] || 'Hidden',
        error: response.status >= 400 ? `HTTP ${response.status}` : null,
        timestamp: Date.now(),
      });
    } catch (err) {
      const isTimeout = err && err.name === 'AbortError';
      return res.json({
        ok: false,
        source: 'LIVE',
        status: null,
        finalUrl: current.url,
        redirectCount: redirects,
        totalMs: Math.max(1, Math.round(performance.now() - t0)),
        ssrfMode: 'socket-pinned-dns',
        error: isTimeout ? 'Timeout' : 'Network or TLS failure',
        timestamp: Date.now(),
      });
    }
  });

  app.get('/api/dns-check', async (req, res) => {
    const ip = getClientIp(req) || 'unknown';
    const rl = checkRate(`dns:${ip}`, 15, 10_000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
    }

    if (Array.isArray(req.query.provider) || Array.isArray(req.query.name) || Array.isArray(req.query.type)) {
      return res.status(400).json({ ok: false, error: 'Duplicate query parameters are not permitted.' });
    }
    const rawProvider = getSingleQueryParam(req.query, 'provider');
    const providerKey = (rawProvider ?? 'cloudflare').trim().toLowerCase();
    const provider = DOH_ENDPOINTS.get(providerKey);
    if (!provider) {
      return res.status(400).json({ ok: false, error: 'Unsupported DoH provider. Use cloudflare, google, or quad9.' });
    }

    const rawName = getSingleQueryParam(req.query, 'name');
    const domainCheck = validateDomainName(rawName ?? 'example.com');
    if (!domainCheck.ok) {
      return res.status(400).json({ ok: false, error: domainCheck.error });
    }

    const typeCheck = validateDnsType(getSingleQueryParam(req.query, 'type'));
    if (!typeCheck.ok) {
      return res.status(400).json({ ok: false, error: typeCheck.error });
    }
    const rrType = typeCheck.type;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const t0 = performance.now();

    try {
      const queryUrl = `${provider.url}?name=${encodeURIComponent(domainCheck.domain)}&type=${encodeURIComponent(rrType)}`;
      const response = await fetchFn(queryUrl, {
        method: 'GET',
        redirect: 'error',
        cache: 'no-store',
        headers: { Accept: 'application/dns-json' },
        signal: controller.signal,
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      if (!response.ok) {
        return res.json({
          ok: false,
          source: 'LIVE',
          provider: providerKey,
          providerLabel: provider.label,
          domain: domainCheck.domain,
          type: rrType,
          latencyMs,
          dohHttpLatencyMs: latencyMs,
          status: response.status,
          answers: [],
          note: 'HTTPS DoH resolver lookup timing (not OS system DNS or raw ICMP latency).',
          error: `DoH HTTP ${response.status}`,
          timestamp: Date.now(),
        });
      }
      const rawText = await response.text();
      if (rawText.length > 65536) {
        return res.json({
          ok: false,
          source: 'LIVE',
          provider: providerKey,
          providerLabel: provider.label,
          domain: domainCheck.domain,
          type: rrType,
          latencyMs,
          dohHttpLatencyMs: latencyMs,
          answers: [],
          note: 'HTTPS DoH resolver lookup timing (not OS system DNS or raw ICMP latency).',
          error: 'Oversized DoH response',
          timestamp: Date.now(),
        });
      }
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
      if (!data || typeof data !== 'object' || typeof data.Status !== 'number') {
        return res.json({
          ok: false,
          source: 'LIVE',
          provider: providerKey,
          providerLabel: provider.label,
          domain: domainCheck.domain,
          type: rrType,
          latencyMs,
          dohHttpLatencyMs: latencyMs,
          answers: [],
          note: 'HTTPS DoH resolver lookup timing (not OS system DNS or raw ICMP latency).',
          error: 'Malformed DoH JSON response',
          timestamp: Date.now(),
        });
      }
      const answers = Array.isArray(data.Answer)
        ? data.Answer.slice(0, 12).map((a) => ({
            data: String(a && a.data !== undefined ? a.data : '').slice(0, 256),
            ttl: Number.isFinite(Number(a && a.TTL)) ? Math.max(0, Number(a.TTL)) : 0,
            type: Number.isFinite(Number(a && a.type)) ? Number(a.type) : 0,
          }))
        : [];
      return res.json({
        ok: data.Status === 0,
        source: 'LIVE',
        provider: providerKey,
        providerLabel: provider.label,
        domain: domainCheck.domain,
        type: rrType,
        latencyMs,
        dohHttpLatencyMs: latencyMs,
        dnsStatus: data.Status,
        answers,
        note: 'HTTPS DoH resolver lookup timing (not OS system DNS or raw ICMP latency).',
        error: data.Status === 0 ? null : `DNS status code ${data.Status}`,
        timestamp: Date.now(),
      });
    } catch (err) {
      const isTimeout = err && err.name === 'AbortError';
      return res.json({
        ok: false,
        source: 'LIVE',
        provider: providerKey,
        providerLabel: provider.label,
        domain: domainCheck.domain,
        type: rrType,
        latencyMs: Math.max(1, Math.round(performance.now() - t0)),
        answers: [],
        note: 'HTTPS DoH resolver lookup timing (not OS system DNS or raw ICMP latency).',
        error: isTimeout ? 'DoH timeout' : 'DoH unreachable',
        timestamp: Date.now(),
      });
    } finally {
      clearTimeout(timer);
    }
  });

  app.get('/api/speedtest/download', (req, res) => {
    const ip = getClientIp(req) || 'unknown';
    const rl = checkRate(`dl:${ip}`, 8, 15_000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return res.status(429).json({ ok: false, error: 'Too many speed tests. Please wait a moment.' });
    }

    if (Array.isArray(req.query.size)) {
      return res.status(400).json({ ok: false, error: 'Invalid size parameter.' });
    }
    const rawSize = getSingleQueryParam(req.query, 'size');
    const sizeKey = (rawSize ?? '1mb').trim().toLowerCase();
    const totalBytes = SPEED_SIZES.get(sizeKey);
    if (!totalBytes) {
      return res.status(400).json({ ok: false, error: 'Invalid size. Use 512kb, 1mb, 5mb, or 10mb.' });
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(totalBytes));
    res.setHeader('Content-Encoding', 'identity');
    res.setHeader('X-Payload-Bytes', String(totalBytes));
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('X-Accel-Buffering', 'no');

    let remaining = totalBytes;
    let closed = false;

    res.on('close', () => {
      closed = true;
    });

    function sendNext() {
      while (!closed && remaining > 0) {
        const sliceSize = Math.min(CHUNK_SIZE, remaining);
        const chunk = sliceSize === CHUNK_SIZE ? RANDOM_CHUNK : RANDOM_CHUNK.subarray(0, sliceSize);
        remaining -= sliceSize;
        const canContinue = res.write(chunk);
        if (!canContinue) {
          res.once('drain', sendNext);
          return;
        }
      }
      if (!closed && remaining <= 0) {
        res.end();
      }
    }

    sendNext();
  });

  app.post('/api/speedtest/upload', (req, res) => {
    const ip = getClientIp(req) || 'unknown';
    const rl = checkRate(`ul:${ip}`, 8, 15_000);
    if (!rl.allowed) {
      req.resume();
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return res.status(429).json({ ok: false, error: 'Too many speed tests. Please wait a moment.' });
    }

    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES) {
      req.resume();
      return res.status(413).json({ ok: false, error: 'Upload test payload too large (max 12MB).' });
    }

    const start = performance.now();
    let bytesReceived = 0;
    let finished = false;

    req.on('data', (chunk) => {
      if (finished) return;
      bytesReceived += chunk.length;
      if (bytesReceived > MAX_UPLOAD_BYTES) {
        finished = true;
        res.status(413).json({ ok: false, error: 'Upload test payload too large (max 12MB).' });
        req.destroy();
      }
    });

    req.on('end', () => {
      if (finished) return;
      finished = true;
      // Report verified byte count and server-side receive timing separately.
      // Network upload throughput MUST be calculated client-side from XHR upload lifecycle.
      const serverReceiveMs = Math.max(0, Math.round(performance.now() - start));
      return res.json({
        ok: true,
        bytes: bytesReceived,
        serverReceiveMs,
        serverProcessMs: serverReceiveMs,
        mbps: null,
        timingSource: 'client-required',
        runtime: 'express',
        note: 'Throughput must be computed client-side from upload transmission duration.',
      });
    });

    req.on('error', () => {
      if (finished) return;
      finished = true;
      if (!res.headersSent) {
        res.status(400).json({ ok: false, error: 'Upload stream interrupted.' });
      }
    });
  });

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ ok: false, error: 'API route not found' });
  });

  function servePublicAsset(req, res, entry) {
    const fullPath = path.resolve(__dirname, entry.file);
    if (!fullPath.startsWith(__dirname + path.sep)) {
      return res.status(403).end();
    }
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      return res.status(404).end();
    }

    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    res.setHeader('Content-Type', entry.type);
    res.setHeader('ETag', etag);

    if (req.path.startsWith('/fonts/') || req.path.startsWith('/icons/') || req.path.endsWith('.wasm')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }

    if (req.headers['if-none-match'] === etag && !req.path.endsWith('sw.js')) {
      return res.status(304).end();
    }

    const shouldCompress = COMPRESSIBLE_TYPES.test(entry.type) && stat.size >= 256;
    if (!shouldCompress) {
      res.setHeader('Content-Length', String(stat.size));
      return res.sendFile(fullPath);
    }

    res.setHeader('Vary', 'Accept-Encoding');
    const accept = String(req.headers['accept-encoding'] || '');
    const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : 'identity';
    const cacheKey = `${entry.file}:${stat.mtimeMs}:${encoding}`;

    let payload = staticCache.get(cacheKey);
    if (!payload) {
      const raw = fs.readFileSync(fullPath);
      if (encoding === 'br') {
        payload = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
      } else if (encoding === 'gzip') {
        payload = zlib.gzipSync(raw, { level: 6 });
      } else {
        payload = raw;
      }
      for (const k of staticCache.keys()) {
        if (k.startsWith(entry.file + ':') && k !== cacheKey) staticCache.delete(k);
      }
      staticCache.set(cacheKey, payload);
    }

    if (encoding !== 'identity') {
      res.setHeader('Content-Encoding', encoding);
    }
    res.setHeader('Content-Length', String(payload.length));
    return res.end(payload);
  }

  app.get('*', (req, res) => {
    const entry = PUBLIC_FILES.get(req.path);
    if (entry) {
      return servePublicAsset(req, res, entry);
    }
    if (!path.extname(req.path)) {
      return servePublicAsset(req, res, PUBLIC_FILES.get('/index.html'));
    }
    return res.status(404).end();
  });

  // Global safe error handler — never expose stack traces or internals to clients.
  app.use((err, _req, res, _next) => {
    console.error('[server error]', err && err.message ? err.message : err);
    if (res.headersSent) return;
    res.status(500).json({ ok: false, error: 'Internal server error' });
  });

  return app;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const app = createApp();
  app.listen(PORT, HOST, () => {
    console.log(`AOD Network Tracker running at http://${HOST}:${PORT} (trust proxy: ${JSON.stringify(TRUST_PROXY_SETTING)})`);
  });
}
