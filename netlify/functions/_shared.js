/**
 * Shared security, allowlist, SSRF protection, rate-limiting, and response helpers
 * used by both local Express (server.js) and Netlify Functions (netlify/functions/*).
 */

export const PING_TARGETS = new Map([
  ['echo', { label: 'This Server (RTT)', url: null, mode: 'echo' }],
  ['8.8.8.8', { label: '8.8.8.8 (Google DNS)', url: 'https://dns.google/', mode: 'server' }],
  ['1.1.1.1', { label: '1.1.1.1 (Cloudflare)', url: 'https://one.one.one.one/', mode: 'server' }],
  ['quad9', { label: '9.9.9.9 (Quad9)', url: 'https://quad9.net/', mode: 'server' }],
  ['gstatic', { label: 'gstatic.com (204)', url: 'https://www.gstatic.com/generate_204', mode: 'server' }],
  ['example.com', { label: 'example.com', url: 'https://example.com/', mode: 'server' }],
]);

export const DOH_ENDPOINTS = new Map([
  ['cloudflare', { label: 'Cloudflare DoH', url: 'https://cloudflare-dns.com/dns-query' }],
  ['google', { label: 'Google DoH', url: 'https://dns.google/resolve' }],
  ['quad9', { label: 'Quad9 DoH', url: 'https://dns.quad9.net:5053/dns-query' }],
]);

export const SPEED_SIZES = new Map([
  ['512kb', 512 * 1024],
  ['1mb', 1 * 1024 * 1024],
  ['5mb', 5 * 1024 * 1024],
  ['10mb', 10 * 1024 * 1024],
]);

export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
export const NETLIFY_MAX_BODY_BYTES = 5 * 1024 * 1024;
export const MAX_HTTP_CHECK_REDIRECTS = 3;

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

const rateBuckets = new Map();

export function allowRate(key, limit, windowMs) {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now >= entry.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) {
        if (now >= v.resetAt) rateBuckets.delete(k);
      }
    }
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count += 1;
  return true;
}

export function getClientIpFromHeaders(headers = {}, fallback = '') {
  const get = (name) => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(val) ? val[0] : val;
  };
  const nf = get('x-nf-client-connection-ip');
  if (nf) return String(nf).replace(/^::ffff:/, '').trim();
  const xff = get('x-forwarded-for');
  if (xff) return String(xff).split(',')[0].replace(/^::ffff:/, '').trim();
  return String(fallback || '').replace(/^::ffff:/, '').trim();
}

export function isPrivateOrLoopbackIp(ip) {
  if (!ip) return true;
  const clean = String(ip).trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '');
  if (clean === '::1' || clean === '::' || clean === '0.0.0.0') return true;
  if (clean.startsWith('127.') || clean.startsWith('0.')) return true;
  if (clean.startsWith('10.') || clean.startsWith('192.168.')) return true;
  if (clean.startsWith('169.254.')) return true;
  const m172 = clean.match(/^172\.(\d+)\./);
  if (m172) {
    const s = Number(m172[1]);
    if (s >= 16 && s <= 31) return true;
  }
  const m100 = clean.match(/^100\.(\d+)\./);
  if (m100) {
    const s = Number(m100[1]);
    if (s >= 64 && s <= 127) return true;
  }
  if (clean.startsWith('192.0.0.') || clean.startsWith('192.0.2.') || clean.startsWith('198.51.100.') || clean.startsWith('203.0.113.')) {
    return true;
  }
  const m198 = clean.match(/^198\.(\d+)\./);
  if (m198) {
    const s = Number(m198[1]);
    if (s === 18 || s === 19) return true;
  }
  if (/^(fc|fd|fe80|fe90|fea0|feb0|ff)/i.test(clean)) return true;
  return false;
}

export function isBlockedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === 'ip6-localhost' || host === 'metadata.google.internal') return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.arpa')) return true;
  // Raw IPv4 literal
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts.some((n) => n > 255)) return true;
    return isPrivateOrLoopbackIp(host);
  }
  // Decimal/hex/octal obfuscated IPv4 literals
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  // IPv6 literal
  if (host.includes(':')) return isPrivateOrLoopbackIp(host);
  return false;
}

export function validatePublicHttpsUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, error: 'URL must be a non-empty HTTPS address (max 512 chars).' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL syntax.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS URLs are permitted by server policy.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded credentials in URLs are rejected.' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: 'Only standard HTTPS port 443 is permitted.' };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return { ok: false, error: 'Private, loopback, link-local, or internal destinations are blocked.' };
  }
  return { ok: true, url: parsed.toString(), hostname: parsed.hostname };
}

export function validateDomainName(rawDomain) {
  const clean = String(rawDomain || '').trim().toLowerCase().replace(/\.$/, '');
  if (!DOMAIN_RE.test(clean) || isBlockedHostname(clean)) {
    return { ok: false, error: 'Enter a valid public domain name (e.g. example.com).' };
  }
  return { ok: true, domain: clean };
}

export function clampTimeout(raw, fallback = 3000, min = 250, max = 10_000) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
}

export function getCorsHeaders(originHeader) {
  const allowedEnv = process.env.ALLOWED_ORIGINS || '';
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    'Pragma': 'no-cache',
  };
  if (originHeader && allowedEnv) {
    const allowed = allowedEnv.split(',').map((s) => s.trim()).filter(Boolean);
    if (allowed.includes(originHeader)) {
      headers['Access-Control-Allow-Origin'] = originHeader;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type';
      headers['Vary'] = 'Origin';
    }
  }
  return headers;
}

export function jsonResponse(statusCode, payload, originHeader = '') {
  return {
    statusCode,
    headers: {
      ...getCorsHeaders(originHeader),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(payload),
  };
}
