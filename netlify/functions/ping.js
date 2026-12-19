import { performance } from 'perf_hooks';
import { PING_TARGETS, checkRate, clampTimeout, getClientIpFromHeaders, getCorsHeaders, jsonResponse } from './_shared.js';

export async function handler(event, deps = {}) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  if (event.httpMethod && event.httpMethod !== 'GET') {
    return jsonResponse(405, { ok: false, error: 'Method not allowed. Use GET.' }, origin);
  }
  const ip = getClientIpFromHeaders(event.headers) || 'unknown';
  const rl = checkRate(`nf-ping:${ip}`, 15, 5000);
  if (!rl.allowed) {
    return jsonResponse(
      429,
      { ok: false, error: 'Rate limit exceeded' },
      origin,
      { 'Retry-After': String(rl.retryAfterSec) }
    );
  }

  const targetKey = String(event.queryStringParameters?.target ?? 'echo').trim().toLowerCase();
  const targetConfig = PING_TARGETS.get(targetKey);
  if (!targetConfig) {
    return jsonResponse(400, {
      ok: false,
      error: 'Unsupported server probe target. Use custom browser probe mode instead.',
    }, origin);
  }

  const timeoutMs = clampTimeout(event.queryStringParameters?.timeout, 3000, 250, 10_000);

  if (targetConfig.mode === 'echo') {
    return jsonResponse(200, {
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
    }, origin);
  }

  const fetchFn = deps.fetchFn || globalThis.fetch;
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
      if (response.body) await response.body.cancel().catch(() => {});
    }
    const rttMs = Math.max(1, Math.round(performance.now() - start));
    const healthy = response.status >= 200 && response.status < 400;
    return jsonResponse(200, {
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
    }, origin);
  } catch (err) {
    const rttMs = Math.max(1, Math.round(performance.now() - start));
    const isTimeout = err && err.name === 'AbortError';
    return jsonResponse(200, {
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
    }, origin);
  } finally {
    clearTimeout(timer);
  }
}
