import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { performance } from 'perf_hooks';
import { fileURLToPath } from 'url';
import {
  PING_TARGETS,
  DOH_ENDPOINTS,
  SPEED_SIZES,
  MAX_UPLOAD_BYTES,
  MAX_HTTP_CHECK_REDIRECTS,
  allowRate,
  clampTimeout,
  isPrivateOrLoopbackIp,
  validatePublicHttpsUrl,
  validateDomainName,
} from './netlify/functions/_shared.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Pre-generated incompressible 64KB chunk reused for streaming download tests.
const CHUNK_SIZE = 64 * 1024;
const RANDOM_CHUNK = crypto.randomBytes(CHUNK_SIZE);

function getClientIp(req) {
  const raw = req.ip || req.socket?.remoteAddress || '';
  return raw.replace(/^::ffff:/, '').trim();
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (req.path === '/' || req.path === '/index.html' || req.path === '/sw.js' || req.path === '/service-worker.js') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
  }
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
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
  if (!allowRate(`ping:${ip}`, 20, 5000)) {
    return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
  }

  const targetKey = String(req.query.target ?? 'echo').trim().toLowerCase();
  const targetConfig = PING_TARGETS.get(targetKey);
  if (!targetConfig) {
    return res.status(400).json({
      ok: false,
      error: 'Unsupported server probe target. Use custom browser probe mode instead.',
    });
  }

  const timeoutMs = clampTimeout(req.query.timeout, 3000, 250, 10_000);

  if (targetConfig.mode === 'echo') {
    return res.json({
      ok: true,
      target: targetKey,
      label: targetConfig.label,
      mode: 'echo',
      source: 'LIVE',
      status: 200,
      rttMs: 0,
      timestamp: Date.now(),
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();

  try {
    let response = await fetch(targetConfig.url, {
      method: 'HEAD',
      redirect: 'error',
      cache: 'no-store',
      signal: controller.signal,
    });

    if (response.status === 405) {
      response = await fetch(targetConfig.url, {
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
  if (!allowRate(`http:${ip}`, 10, 10_000)) {
    return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
  }

  const check = validatePublicHttpsUrl(req.query.url);
  if (!check.ok) {
    return res.status(400).json({ ok: false, error: check.error });
  }

  const timeoutMs = clampTimeout(req.query.timeout, 5000, 500, 10_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();

  let currentUrl = check.url;
  let redirects = 0;

  try {
    let response;
    while (redirects <= MAX_HTTP_CHECK_REDIRECTS) {
      response = await fetch(currentUrl, {
        method: 'HEAD',
        redirect: 'manual',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (response.status === 405) {
        response = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (response.body) await response.body.cancel().catch(() => {});
      }
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        if (!loc) break;
        const resolved = new URL(loc, currentUrl).toString();
        const nextCheck = validatePublicHttpsUrl(resolved);
        if (!nextCheck.ok) {
          return res.json({
            ok: false,
            source: 'LIVE',
            status: response.status,
            finalUrl: currentUrl,
            redirectCount: redirects,
            totalMs: Math.round(performance.now() - t0),
            error: `Blocked redirect: ${nextCheck.error}`,
            timestamp: Date.now(),
          });
        }
        currentUrl = nextCheck.url;
        redirects += 1;
        continue;
      }
      break;
    }

    const totalMs = Math.max(1, Math.round(performance.now() - t0));
    const cl = Number(response.headers.get('content-length'));
    return res.json({
      ok: response.status >= 200 && response.status < 400,
      source: 'LIVE',
      status: response.status,
      finalUrl: currentUrl,
      redirectCount: redirects,
      ttfbMs: totalMs,
      totalMs,
      sizeBytes: Number.isFinite(cl) ? cl : null,
      https: currentUrl.startsWith('https://'),
      cacheStatus: response.headers.get('cf-cache-status') || response.headers.get('x-cache') || response.headers.get('cache-control') || 'Not reported',
      contentType: response.headers.get('content-type') || 'Unknown',
      server: response.headers.get('server') || 'Hidden',
      error: response.status >= 400 ? `HTTP ${response.status}` : null,
      timestamp: Date.now(),
    });
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return res.json({
      ok: false,
      source: 'LIVE',
      status: null,
      finalUrl: currentUrl,
      redirectCount: redirects,
      totalMs: Math.max(1, Math.round(performance.now() - t0)),
      error: isTimeout ? 'Timeout' : 'Network or TLS failure',
      timestamp: Date.now(),
    });
  } finally {
    clearTimeout(timer);
  }
});

app.get('/api/dns-check', async (req, res) => {
  const ip = getClientIp(req) || 'unknown';
  if (!allowRate(`dns:${ip}`, 15, 10_000)) {
    return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
  }

  const providerKey = String(req.query.provider ?? 'cloudflare').trim().toLowerCase();
  const provider = DOH_ENDPOINTS.get(providerKey);
  if (!provider) {
    return res.status(400).json({ ok: false, error: 'Unsupported DoH provider. Use cloudflare, google, or quad9.' });
  }

  const domainCheck = validateDomainName(req.query.name ?? 'example.com');
  if (!domainCheck.ok) {
    return res.status(400).json({ ok: false, error: domainCheck.error });
  }

  const rawType = String(req.query.type ?? 'A').trim().toUpperCase();
  const rrType = rawType === 'AAAA' ? 'AAAA' : 'A';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  const t0 = performance.now();

  try {
    const queryUrl = `${provider.url}?name=${encodeURIComponent(domainCheck.domain)}&type=${encodeURIComponent(rrType)}`;
    const response = await fetch(queryUrl, {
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
        status: response.status,
        answers: [],
        error: `DoH HTTP ${response.status}`,
        timestamp: Date.now(),
      });
    }
    const data = await response.json();
    const answers = Array.isArray(data.Answer)
      ? data.Answer.slice(0, 12).map((a) => ({
          data: String(a.data || ''),
          ttl: Number(a.TTL) || 0,
          type: Number(a.type) || 0,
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
      dnsStatus: Number(data.Status ?? -1),
      answers,
      note: 'HTTPS DoH endpoint measurement (not device system DNS).',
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
      error: isTimeout ? 'DoH timeout' : 'DoH unreachable',
      timestamp: Date.now(),
    });
  } finally {
    clearTimeout(timer);
  }
});

app.get('/api/speedtest/download', (req, res) => {
  const ip = getClientIp(req) || 'unknown';
  if (!allowRate(`dl:${ip}`, 8, 15_000)) {
    return res.status(429).json({ ok: false, error: 'Too many speed tests. Please wait a moment.' });
  }

  const sizeKey = String(req.query.size ?? '1mb').trim().toLowerCase();
  const totalBytes = SPEED_SIZES.get(sizeKey);
  if (!totalBytes) {
    return res.status(400).json({ ok: false, error: 'Invalid size. Use 512kb, 1mb, 5mb, or 10mb.' });
  }

  res.status(200);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(totalBytes));
  res.setHeader('Content-Encoding', 'identity');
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
  if (!allowRate(`ul:${ip}`, 8, 15_000)) {
    req.resume();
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
    const elapsedSec = Math.max((performance.now() - start) / 1000, 0.001);
    const mbps = (bytesReceived * 8) / elapsedSec / 1_000_000;
    return res.json({
      ok: true,
      bytes: bytesReceived,
      durationMs: Math.round(elapsedSec * 1000),
      mbps: Number(mbps.toFixed(2)),
      runtime: 'express',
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

const PUBLIC_FILES = new Map([
  ['/',                              { file: 'index.html',                       type: 'text/html; charset=utf-8' }],
  ['/index.html',                    { file: 'index.html',                       type: 'text/html; charset=utf-8' }],
  ['/manifest.webmanifest',          { file: 'manifest.webmanifest',             type: 'application/manifest+json; charset=utf-8' }],
  ['/manifest.json',                 { file: 'manifest.webmanifest',             type: 'application/manifest+json; charset=utf-8' }],
  ['/sw.js',                         { file: 'sw.js',                            type: 'application/javascript; charset=utf-8' }],
  ['/service-worker.js',             { file: 'service-worker.js',                type: 'application/javascript; charset=utf-8' }],
  ['/icon.svg',                      { file: 'icon.svg',                         type: 'image/svg+xml' }],
  ['/robots.txt',                    { file: 'robots.txt',                       type: 'text/plain; charset=utf-8' }],
  ['/css/fonts.css',                 { file: 'css/fonts.css',                    type: 'text/css; charset=utf-8' }],
  ['/css/aod-modules.css',           { file: 'css/aod-modules.css',              type: 'text/css; charset=utf-8' }],
  ['/fonts/space-grotesk-latin.woff2',  { file: 'fonts/space-grotesk-latin.woff2',  type: 'font/woff2' }],
  ['/fonts/jetbrains-mono-latin.woff2', { file: 'fonts/jetbrains-mono-latin.woff2', type: 'font/woff2' }],
  ['/js/aether-runtime.js',          { file: 'js/aether-runtime.js',             type: 'application/javascript; charset=utf-8' }],
  ['/js/aod-engines.js',             { file: 'js/aod-engines.js',                type: 'application/javascript; charset=utf-8' }],
  ['/js/aod-views.js',               { file: 'js/aod-views.js',                  type: 'application/javascript; charset=utf-8' }],
  ['/wasm/aether_core.wasm',         { file: 'wasm/aether_core.wasm',            type: 'application/wasm' }],
  ['/icons/apple-touch-icon.png',    { file: 'icons/apple-touch-icon.png',       type: 'image/png' }],
  ['/icons/pwa-192x192.png',         { file: 'icons/pwa-192x192.png',            type: 'image/png' }],
  ['/icons/pwa-512x512.png',         { file: 'icons/pwa-512x512.png',            type: 'image/png' }],
  ['/icons/pwa-maskable-512x512.png',{ file: 'icons/pwa-maskable-512x512.png',   type: 'image/png' }],
]);

const COMPRESSIBLE_TYPES = /^(text\/|application\/(javascript|manifest\+json|wasm)|image\/svg\+xml)/;
const staticCache = new Map();

function servePublicAsset(req, res, entry) {
  const fullPath = path.join(__dirname, entry.file);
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
    // Keep cache bounded to current file versions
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

app.listen(PORT, HOST, () => {
  console.log(`AOD Network Tracker running at http://${HOST}:${PORT}`);
});
