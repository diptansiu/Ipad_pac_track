import { performance } from 'perf_hooks';
import {
  MAX_HTTP_CHECK_REDIRECTS,
  checkRate,
  clampTimeout,
  getClientIpFromHeaders,
  getCorsHeaders,
  jsonResponse,
  resolveAndValidatePublicHost,
  validatePublicHttpsUrl,
} from './_shared.js';

export async function handler(event, deps = {}) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  if (event.httpMethod && event.httpMethod !== 'GET') {
    return jsonResponse(405, { ok: false, error: 'Method not allowed. Use GET.' }, origin);
  }
  const ip = getClientIpFromHeaders(event.headers) || 'unknown';
  const rl = checkRate(`nf-http:${ip}`, 10, 10_000);
  if (!rl.allowed) {
    return jsonResponse(
      429,
      { ok: false, error: 'Rate limit exceeded' },
      origin,
      { 'Retry-After': String(rl.retryAfterSec) }
    );
  }

  const check = validatePublicHttpsUrl(event.queryStringParameters?.url);
  if (!check.ok) {
    return jsonResponse(400, { ok: false, error: check.error }, origin);
  }

  const lookupFn = deps.lookupFn;
  const fetchFn = deps.fetchFn || globalThis.fetch;
  const timeoutMs = clampTimeout(event.queryStringParameters?.timeout, 5000, 500, 10_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();

  let currentUrl = check.url;
  let currentHost = check.hostname;
  let redirects = 0;

  try {
    let response;
    while (true) {
      // Pre-flight DNS validation on every hop. Note: serverless fetch() cannot pin
      // the validated IP at the TCP socket layer; use server.js for socket-pinned checks.
      const dnsCheck = await resolveAndValidatePublicHost(currentHost, lookupFn);
      if (!dnsCheck.ok) {
        return jsonResponse(redirects === 0 ? 400 : 200, {
          ok: false,
          source: 'LIVE',
          status: null,
          finalUrl: currentUrl,
          redirectCount: redirects,
          totalMs: Math.max(1, Math.round(performance.now() - t0)),
          ssrfMode: 'preflight-dns',
          error: redirects === 0 ? dnsCheck.error : `Blocked redirect: ${dnsCheck.error}`,
          timestamp: Date.now(),
        }, origin);
      }

      response = await fetchFn(currentUrl, {
        method: 'HEAD',
        redirect: 'manual',
        cache: 'no-store',
        signal: controller.signal,
      });

      if (response.status === 405) {
        response = await fetchFn(currentUrl, {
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
        if (redirects >= MAX_HTTP_CHECK_REDIRECTS) {
          return jsonResponse(200, {
            ok: false,
            source: 'LIVE',
            status: response.status,
            finalUrl: currentUrl,
            redirectCount: redirects,
            totalMs: Math.max(1, Math.round(performance.now() - t0)),
            ssrfMode: 'preflight-dns',
            error: `Too many redirects (max ${MAX_HTTP_CHECK_REDIRECTS}).`,
            timestamp: Date.now(),
          }, origin);
        }
        let resolved;
        try {
          resolved = new URL(loc, currentUrl).toString();
        } catch {
          return jsonResponse(200, {
            ok: false,
            source: 'LIVE',
            status: response.status,
            finalUrl: currentUrl,
            redirectCount: redirects,
            totalMs: Math.max(1, Math.round(performance.now() - t0)),
            ssrfMode: 'preflight-dns',
            error: 'Blocked redirect: invalid Location header.',
            timestamp: Date.now(),
          }, origin);
        }
        const nextCheck = validatePublicHttpsUrl(resolved);
        if (!nextCheck.ok) {
          return jsonResponse(200, {
            ok: false,
            source: 'LIVE',
            status: response.status,
            finalUrl: currentUrl,
            redirectCount: redirects,
            totalMs: Math.max(1, Math.round(performance.now() - t0)),
            ssrfMode: 'preflight-dns',
            error: `Blocked redirect: ${nextCheck.error}`,
            timestamp: Date.now(),
          }, origin);
        }
        currentUrl = nextCheck.url;
        currentHost = nextCheck.hostname;
        redirects += 1;
        continue;
      }
      break;
    }

    const totalMs = Math.max(1, Math.round(performance.now() - t0));
    const clHeader = response.headers.get('content-length');
    const cl = clHeader !== null ? Number(clHeader) : NaN;
    return jsonResponse(200, {
      ok: response.status >= 200 && response.status < 400,
      source: 'LIVE',
      status: response.status,
      finalUrl: currentUrl,
      redirectCount: redirects,
      ttfbMs: totalMs,
      totalMs,
      sizeBytes: Number.isFinite(cl) && cl >= 0 ? cl : null,
      https: currentUrl.startsWith('https://'),
      ssrfMode: 'preflight-dns',
      cacheStatus: response.headers.get('cf-cache-status') || response.headers.get('x-cache') || response.headers.get('cache-control') || 'Not reported',
      contentType: response.headers.get('content-type') || 'Unknown',
      server: response.headers.get('server') || 'Hidden',
      error: response.status >= 400 ? `HTTP ${response.status}` : null,
      timestamp: Date.now(),
    }, origin);
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return jsonResponse(200, {
      ok: false,
      source: 'LIVE',
      status: null,
      finalUrl: currentUrl,
      redirectCount: redirects,
      totalMs: Math.max(1, Math.round(performance.now() - t0)),
      ssrfMode: 'preflight-dns',
      error: isTimeout ? 'Timeout' : 'Network or TLS failure',
      timestamp: Date.now(),
    }, origin);
  } finally {
    clearTimeout(timer);
  }
}
