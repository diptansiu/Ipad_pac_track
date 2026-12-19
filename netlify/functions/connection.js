import { PING_TARGETS, DOH_ENDPOINTS, getClientIpFromHeaders, isPrivateOrLoopbackIp, getCorsHeaders, jsonResponse } from './_shared.js';

export async function handler(event) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  if (event.httpMethod && event.httpMethod !== 'GET') {
    return jsonResponse(405, { ok: false, error: 'Method not allowed. Use GET.' }, origin);
  }
  const ip = getClientIpFromHeaders(event.headers);
  return jsonResponse(200, {
    ok: true,
    ip: ip || null,
    isPrivate: isPrivateOrLoopbackIp(ip),
    serverTime: Date.now(),
    runtime: 'netlify-function',
    ssrfMode: 'preflight-dns',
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
  }, origin);
}
