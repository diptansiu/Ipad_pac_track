import { performance } from 'perf_hooks';
import {
  MAX_HTTP_CHECK_REDIRECTS,
  allowRate,
  clampTimeout,
  getClientIpFromHeaders,
  getCorsHeaders,
  jsonResponse,
  validatePublicHttpsUrl,
} from './_shared.js';

export async function handler(event) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  const ip = getClientIpFromHeaders(event.headers) || 'unknown';
  if (!allowRate(`nf-http:${ip}`, 10, 10_000)) {
    return jsonResponse(429, { ok: false, error: 'Rate limit exceeded' }, origin);
  }

  const check = validatePublicHttpsUrl(event.queryStringParameters?.url);
  if (!check.ok) {
    return jsonResponse(400, { ok: false, error: check.error }, origin);
  }

  const timeoutMs = clampTimeout(event.queryStringParameters?.timeout, 5000, 500, 10_000);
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
          return jsonResponse(200, {
            ok: false,
            source: 'LIVE',
            status: response.status,
            finalUrl: currentUrl,
            redirectCount: redirects,
            totalMs: Math.round(performance.now() - t0),
            error: `Blocked redirect: ${nextCheck.error}`,
          }, origin);
        }
        currentUrl = nextCheck.url;
        redirects += 1;
        continue;
      }
      break;
    }

    const totalMs = Math.max(1, Math.round(performance.now() - t0));
    const cl = Number(response.headers.get('content-length'));
    return jsonResponse(200, {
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
      error: isTimeout ? 'Timeout' : 'Network or TLS failure',
      timestamp: Date.now(),
    }, origin);
  } finally {
    clearTimeout(timer);
  }
}
