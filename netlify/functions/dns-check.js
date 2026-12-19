import { performance } from 'perf_hooks';
import { DOH_ENDPOINTS, allowRate, getClientIpFromHeaders, getCorsHeaders, jsonResponse, validateDomainName } from './_shared.js';

export async function handler(event) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  const ip = getClientIpFromHeaders(event.headers) || 'unknown';
  if (!allowRate(`nf-dns:${ip}`, 15, 10_000)) {
    return jsonResponse(429, { ok: false, error: 'Rate limit exceeded' }, origin);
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

  const rawType = String(event.queryStringParameters?.type ?? 'A').trim().toUpperCase();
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
      return jsonResponse(200, {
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
      }, origin);
    }
    const data = await response.json();
    const answers = Array.isArray(data.Answer)
      ? data.Answer.slice(0, 12).map((a) => ({
          data: String(a.data || ''),
          ttl: Number(a.TTL) || 0,
          type: Number(a.type) || 0,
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
      dnsStatus: Number(data.Status ?? -1),
      answers,
      note: 'HTTPS DoH endpoint measurement (not device system DNS).',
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
      error: isTimeout ? 'DoH timeout' : 'DoH unreachable',
      timestamp: Date.now(),
    }, origin);
  } finally {
    clearTimeout(timer);
  }
}
