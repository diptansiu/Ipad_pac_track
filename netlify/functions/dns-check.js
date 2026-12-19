import { performance } from 'perf_hooks';
import {
  DOH_ENDPOINTS,
  checkRate,
  getClientIpFromHeaders,
  getCorsHeaders,
  jsonResponse,
  validateDnsType,
  validateDomainName,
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
  const rl = checkRate(`nf-dns:${ip}`, 15, 10_000);
  if (!rl.allowed) {
    return jsonResponse(
      429,
      { ok: false, error: 'Rate limit exceeded' },
      origin,
      { 'Retry-After': String(rl.retryAfterSec) }
    );
  }

  const providerKey = String(event.queryStringParameters?.provider ?? 'cloudflare').trim().toLowerCase();
  const provider = DOH_ENDPOINTS.get(providerKey);
  if (!provider) {
    return jsonResponse(400, { ok: false, error: 'Unsupported DoH provider. Use cloudflare, google, or quad9.' }, origin);
  }

  const domainCheck = validateDomainName(event.queryStringParameters?.name ?? 'example.com');
  if (!domainCheck.ok) {
    return jsonResponse(400, { ok: false, error: domainCheck.error }, origin);
  }

  const typeCheck = validateDnsType(event.queryStringParameters?.type);
  if (!typeCheck.ok) {
    return jsonResponse(400, { ok: false, error: typeCheck.error }, origin);
  }
  const rrType = typeCheck.type;

  const fetchFn = deps.fetchFn || globalThis.fetch;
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
      return jsonResponse(200, {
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
      }, origin);
    }
    const rawText = await response.text();
    if (rawText.length > 65536) {
      return jsonResponse(200, {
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
      }, origin);
    }
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      data = null;
    }
    if (!data || typeof data !== 'object' || typeof data.Status !== 'number') {
      return jsonResponse(200, {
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
      }, origin);
    }
    const answers = Array.isArray(data.Answer)
      ? data.Answer.slice(0, 12).map((a) => ({
          data: String(a && a.data !== undefined ? a.data : '').slice(0, 256),
          ttl: Number.isFinite(Number(a && a.TTL)) ? Math.max(0, Number(a.TTL)) : 0,
          type: Number.isFinite(Number(a && a.type)) ? Number(a.type) : 0,
        }))
      : [];
    return jsonResponse(200, {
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
    }, origin);
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return jsonResponse(200, {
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
    }, origin);
  } finally {
    clearTimeout(timer);
  }
}
