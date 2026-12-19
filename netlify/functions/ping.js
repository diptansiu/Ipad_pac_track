import { performance } from 'perf_hooks';
import { PING_TARGETS, allowRate, clampTimeout, getClientIpFromHeaders, getCorsHeaders, jsonResponse } from './_shared.js';

export async function handler(event) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  const ip = getClientIpFromHeaders(event.headers) || 'unknown';
  if (!allowRate(`nf-ping:${ip}`, 15, 5000)) {
    return jsonResponse(429, { ok: false, error: 'Rate limit exceeded' }, origin);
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
      source: 'LIVE',
      status: 200,
      rttMs: 0,
      timestamp: Date.now(),
    }, origin);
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
      if (response.body) await response.body.cancel().catch(() => {});
    }
    const rttMs = Math.max(1, Math.round(performance.now() - start));
    const healthy = response.status >= 200 && response.status < 400;
    return jsonResponse(200, {
      ok: healthy,
      target: targetKey,
      label: targetConfig.label,
      mode: 'server',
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
