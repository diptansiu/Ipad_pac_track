/**
 * Shared security, allowlist, SSRF/DNS-rebinding protection, input validation,
 * fixed-window rate limiting, and response helpers used by both local Express
 * (server.js) and Netlify Functions (netlify/functions/*).
 *
 * Security notes:
 * - Rate limiting is an in-memory, per-instance FIXED-WINDOW limiter (not
 *   distributed and not sliding-window). On multi-instance serverless hosts,
 *   enforce shared rate limits at the CDN/edge layer as well.
 * - Express (/api/http-check) pins outbound HTTPS sockets to the DNS-validated
 *   IP address to prevent DNS rebinding. Netlify Functions validate DNS before
 *   fetch() and re-validate every redirect hop, but serverless fetch() does not
 *   expose socket-level IP pinning.
 */
import dns from 'node:dns/promises';
import net from 'node:net';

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
export const MAX_HTTP_CHECK_RESPONSE_BYTES = 256 * 1024;
export const MAX_URL_LENGTH = 512;
export const MAX_RATE_BUCKETS = 5000;

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const ALLOWED_DNS_TYPES = new Set(['A', 'AAAA']);
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.arpa', '.home.arpa', '.localdomain'];

const rateBuckets = new Map();

/**
 * Per-instance fixed-window rate limiter with bounded memory eviction.
 * NOTE: Not shared across instances and NOT a sliding-window limiter.
 */
export function checkRate(key, limit, windowMs) {
  const now = Date.now();
  const safeKey = String(key || 'unknown').slice(0, 128);
  const safeLimit = Math.max(1, Number(limit) || 1);
  const safeWindow = Math.max(1000, Number(windowMs) || 10_000);

  const entry = rateBuckets.get(safeKey);
  if (!entry || now >= entry.resetAt) {
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      for (const [k, v] of rateBuckets) {
        if (now >= v.resetAt) rateBuckets.delete(k);
      }
      // Hard bound: evict oldest inserted keys if still at cap under key-rotation load.
      if (rateBuckets.size >= MAX_RATE_BUCKETS) {
        const overflow = rateBuckets.size - MAX_RATE_BUCKETS + 1;
        let removed = 0;
        for (const k of rateBuckets.keys()) {
          rateBuckets.delete(k);
          removed += 1;
          if (removed >= overflow) break;
        }
      }
    }
    const resetAt = now + safeWindow;
    rateBuckets.set(safeKey, { count: 1, resetAt });
    return { allowed: true, remaining: safeLimit - 1, resetAt, retryAfterSec: 0 };
  }

  if (entry.count >= safeLimit) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return { allowed: false, remaining: 0, resetAt: entry.resetAt, retryAfterSec };
  }

  entry.count += 1;
  return { allowed: true, remaining: safeLimit - entry.count, resetAt: entry.resetAt, retryAfterSec: 0 };
}

export function allowRate(key, limit, windowMs) {
  return checkRate(key, limit, windowMs).allowed;
}

export function resetRateLimitsForTests() {
  rateBuckets.clear();
}

export function getSingleQueryParam(query, name) {
  if (!query || typeof query !== 'object') return undefined;
  const val = query[name];
  if (val === undefined || val === null) return undefined;
  if (Array.isArray(val)) return undefined; // Reject duplicate query-param arrays
  if (typeof val === 'object') return undefined;
  return String(val);
}

/**
 * Parse a strict canonical dotted-quad IPv4 literal (no leading zeros, no octal/hex/shorthand).
 */
export function parseIpv4Strict(input) {
  const s = String(input || '').trim();
  const match = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const octets = [];
  for (let i = 1; i <= 4; i++) {
    const part = match[i];
    if (part.length > 1 && part.startsWith('0')) return null; // reject octal ambiguity
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

function isBlockedIpv4Octets(o) {
  if (!o || o.length !== 4) return true;
  const [a, b, c] = o;
  if (a === 0) return true;                                  // 0.0.0.0/8 (this network / unspecified)
  if (a === 10) return true;                                 // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true;         // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true;                                // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true;                   // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;          // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true;          // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true;          // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true;        // 192.88.99.0/24 (deprecated 6to4 relay)
  if (a === 192 && b === 168) return true;                   // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true;      // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true;       // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true;        // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true;                                 // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + broadcast
  return false;
}

/**
 * Parse an IPv6 address (including compressed `::`, zone IDs stripped rejected, and
 * embedded trailing IPv4 notation like `::ffff:127.0.0.1`) into 16 bytes.
 */
export function parseIpv6ToBytes(input) {
  let s = String(input || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!s || s.includes('%')) return null; // Reject scoped/zone-indexed IPv6 literals
  if (!s.includes(':')) return null;

  // Handle trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1)
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  let tailWords = null;
  if (tail.includes('.')) {
    const v4 = parseIpv4Strict(tail);
    if (!v4) return null;
    tailWords = [((v4[0] << 8) | v4[1]), ((v4[2] << 8) | v4[3])];
    s = s.slice(0, lastColon + 1) + '0:0';
  }

  const dbl = s.split('::');
  if (dbl.length > 2) return null;

  const parseGroups = (part) => {
    if (!part) return [];
    const groups = part.split(':');
    const out = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };

  let words;
  if (dbl.length === 2) {
    const left = parseGroups(dbl[0]);
    const right = parseGroups(dbl[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    words = [...left, ...new Array(missing).fill(0), ...right];
  } else {
    words = parseGroups(s);
    if (!words || words.length !== 8) return null;
  }

  if (tailWords) {
    words[6] = tailWords[0];
    words[7] = tailWords[1];
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    bytes[i * 2] = (words[i] >> 8) & 0xff;
    bytes[i * 2 + 1] = words[i] & 0xff;
  }
  return bytes;
}

function isBlockedIpv6Bytes(b) {
  if (!b || b.length !== 16) return true;
  const allZeroPrefix12 = b.slice(0, 12).every((x) => x === 0);
  const allZeroPrefix10 = b.slice(0, 10).every((x) => x === 0);

  // ::/128 (unspecified) or ::1/128 (loopback)
  if (b.slice(0, 15).every((x) => x === 0) && (b[15] === 0 || b[15] === 1)) return true;
  // IPv4-compatible IPv6 ::/96 (deprecated, may map to IPv4)
  if (allZeroPrefix12) return true;
  // IPv4-mapped IPv6 ::ffff:0:0/96 -> validate embedded IPv4
  if (allZeroPrefix10 && b[10] === 0xff && b[11] === 0xff) {
    return isBlockedIpv4Octets([b[12], b[13], b[14], b[15]]);
  }
  // IPv4-translated ::ffff:0:0:0/96
  if (b.slice(0, 8).every((x) => x === 0) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) {
    return true;
  }
  // NAT64 well-known / local-use prefixes (64:ff9b::/96, 64:ff9b:1::/48)
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return true;
  // Discard-only 0100::/64
  if (b[0] === 0x01 && b[1] === 0x00 && b.slice(2, 8).every((x) => x === 0)) return true;
  // 2001:0000::/32 (Teredo), 2001:0002::/48 (benchmarking), 2001:db8::/32 (documentation)
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x02 && b[4] === 0 && b[5] === 0) return true;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true;
  // 6to4 2002::/16 -> check embedded IPv4 in bytes 2..5
  if (b[0] === 0x20 && b[1] === 0x02) {
    return isBlockedIpv4Octets([b[2], b[3], b[4], b[5]]);
  }
  // Unique local fc00::/7
  if ((b[0] & 0xfe) === 0xfc) return true;
  // Link-local fe80::/10
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true;
  // Deprecated site-local fec0::/10
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true;
  // Multicast ff00::/8
  if (b[0] === 0xff) return true;
  // Only allow Global Unicast range 2000::/3 after above exclusions
  if ((b[0] & 0xe0) !== 0x20) return true;
  return false;
}

/**
 * Returns true if the given IP string is private, loopback, link-local, multicast,
 * unspecified, reserved, IPv4-mapped private IPv6, or unparseable (fail-closed).
 */
export function isPrivateOrLoopbackIp(ip) {
  if (!ip) return true;
  const clean = String(ip).trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;

  const v4 = parseIpv4Strict(clean);
  if (v4) return isBlockedIpv4Octets(v4);

  const v6 = parseIpv6ToBytes(clean);
  if (v6) return isBlockedIpv6Bytes(v6);

  return true; // Fail closed on unparseable or obfuscated IP representations
}

export function isValidIpLiteral(ip) {
  if (!ip) return false;
  const clean = String(ip).trim().replace(/^\[|\]$/g, '');
  return net.isIP(clean) !== 0;
}

export function isBlockedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host.includes('%') || host.includes('@') || /[\s/\\]/.test(host)) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_SUFFIXES.some((suf) => host.endsWith(suf))) return true;

  // Canonical IPv4 literal
  const v4 = parseIpv4Strict(host);
  if (v4) return isBlockedIpv4Octets(v4);

  // IPv6 literal
  if (host.includes(':')) {
    const v6 = parseIpv6ToBytes(host);
    if (!v6) return true;
    return isBlockedIpv6Bytes(v6);
  }

  // Block obfuscated / shorthand / octal / hex numeric IPv4 hostnames (e.g., 2130706433, 127.1, 0177.0.0.1, 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$/i.test(host)) {
    return true;
  }

  // Require at least one dot for non-IP public hostnames
  if (!host.includes('.')) return true;

  return false;
}

export function validatePublicHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'URL must be a non-empty HTTPS address (max 512 chars).' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, error: 'URL must be a non-empty HTTPS address (max 512 chars).' };
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: 'URL contains invalid control characters.' };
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
  const cleanHost = parsed.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  return { ok: true, url: parsed.toString(), hostname: cleanHost, parsed };
}

/**
 * Resolve DNS for a validated public hostname and confirm EVERY returned IP is public.
 * Returns the validated addresses so callers that support socket pinning (Express)
 * can connect strictly to a verified IP and prevent DNS rebinding.
 */
export async function resolveAndValidatePublicHost(hostname, lookupFn = dns.lookup) {
  const cleanHost = String(hostname || '').trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (isBlockedHostname(cleanHost)) {
    return { ok: false, error: 'Private, loopback, link-local, or internal destinations are blocked.', addresses: [] };
  }

  // If the hostname is already a validated public IP literal, no DNS lookup is required.
  const literalFamily = net.isIP(cleanHost);
  if (literalFamily !== 0) {
    if (isPrivateOrLoopbackIp(cleanHost)) {
      return { ok: false, error: 'Private, loopback, link-local, or reserved IP addresses are blocked.', addresses: [] };
    }
    return { ok: true, addresses: [{ address: cleanHost, family: literalFamily }], hostname: cleanHost };
  }

  let results;
  try {
    results = await lookupFn(cleanHost, { all: true, verbatim: true });
  } catch {
    return { ok: false, error: 'DNS resolution failed for destination host.', addresses: [] };
  }

  if (!Array.isArray(results) || results.length === 0) {
    return { ok: false, error: 'Destination host did not resolve to any IP address.', addresses: [] };
  }

  const validated = [];
  for (const r of results) {
    const addr = r && r.address ? String(r.address).trim() : '';
    const family = r && (r.family === 4 || r.family === 6) ? r.family : net.isIP(addr);
    if (!addr || !family || isPrivateOrLoopbackIp(addr)) {
      return {
        ok: false,
        error: 'Destination resolved to a prohibited private, loopback, link-local, or reserved address.',
        addresses: [],
      };
    }
    validated.push({ address: addr, family });
  }

  return { ok: true, addresses: validated, hostname: cleanHost };
}

export function validateDomainName(rawDomain) {
  if (typeof rawDomain !== 'string') {
    return { ok: false, error: 'Enter a valid public domain name (e.g. example.com).' };
  }
  const clean = rawDomain.trim().toLowerCase().replace(/\.$/, '');
  if (!DOMAIN_RE.test(clean) || isBlockedHostname(clean)) {
    return { ok: false, error: 'Enter a valid public domain name (e.g. example.com).' };
  }
  return { ok: true, domain: clean };
}

export function validateDnsType(rawType) {
  if (rawType === undefined || rawType === '') return { ok: true, type: 'A' };
  if (typeof rawType !== 'string') {
    return { ok: false, error: 'Invalid DNS record type. Use A or AAAA.' };
  }
  const upper = rawType.trim().toUpperCase();
  if (!ALLOWED_DNS_TYPES.has(upper)) {
    return { ok: false, error: 'Invalid DNS record type. Use A or AAAA.' };
  }
  return { ok: true, type: upper };
}

export function clampTimeout(raw, fallback = 3000, min = 250, max = 10_000) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
}

/**
 * Safely parse Express TRUST_PROXY configuration.
 * Defaults to `false` (do not trust arbitrary X-Forwarded-For headers) unless explicitly configured.
 */
export function parseTrustProxy(rawEnv) {
  const v = String(rawEnv ?? '').trim().toLowerCase();
  if (!v || v === 'false' || v === '0') return false;
  if (v === 'loopback' || v === 'linklocal' || v === 'uniquelocal') return v;
  if (/^\d+$/.test(v)) {
    const hops = Number(v);
    return hops >= 1 && hops <= 5 ? hops : false;
  }
  // Allow explicit comma-separated valid IPv4/IPv6 addresses or CIDRs (e.g., "10.0.0.1,10.0.0.0/24")
  const parts = String(rawEnv).split(',').map((s) => s.trim()).filter(Boolean);
  const isValidCidrOrIp = (entry) => {
    const slashIdx = entry.indexOf('/');
    const ipPart = slashIdx === -1 ? entry : entry.slice(0, slashIdx);
    const family = net.isIP(ipPart);
    if (family === 0) return false;
    if (slashIdx === -1) return true;
    const prefixStr = entry.slice(slashIdx + 1);
    if (!/^\d{1,3}$/.test(prefixStr)) return false;
    const prefix = Number(prefixStr);
    return family === 4 ? (prefix >= 0 && prefix <= 32) : (prefix >= 0 && prefix <= 128);
  };
  if (parts.length && parts.every(isValidCidrOrIp)) {
    return parts;
  }
  // Refuse unrestricted `true` unless the operator configures a concrete hop count / subnet
  return false;
}

/**
 * Extract client IP for Netlify Functions safely.
 * Prefers platform-verified `x-nf-client-connection-ip`. Only falls back to
 * `x-forwarded-for` rightmost hop (or TRUST_PROXY_HOPS-indexed hop) when valid IP literal.
 */
export function getClientIpFromHeaders(headers = {}, fallback = '') {
  const get = (name) => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(val) ? val[0] : val;
  };
  const nf = get('x-nf-client-connection-ip');
  if (nf) {
    const candidate = String(nf).replace(/^::ffff:/i, '').trim();
    if (isValidIpLiteral(candidate)) return candidate;
  }
  const allowXff = String(process.env.TRUST_X_FORWARDED_FOR || '').toLowerCase() === 'true';
  if (allowXff) {
    const xff = get('x-forwarded-for');
    if (xff) {
      const hops = String(xff).split(',').map((s) => s.replace(/^::ffff:/i, '').trim()).filter(isValidIpLiteral);
      if (hops.length) return hops[hops.length - 1];
    }
  }
  const fb = String(fallback || '').replace(/^::ffff:/i, '').trim();
  return isValidIpLiteral(fb) ? fb : '';
}

export function buildCspHeader() {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self' https:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

export function getCorsHeaders(originHeader) {
  const allowedEnv = process.env.ALLOWED_ORIGINS || '';
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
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

export function jsonResponse(statusCode, payload, originHeader = '', extraHeaders = {}) {
  return {
    statusCode,
    headers: {
      ...getCorsHeaders(originHeader),
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  };
}
