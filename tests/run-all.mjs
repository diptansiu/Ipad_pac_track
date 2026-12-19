/**
 * AETHER // NET-HUD — Comprehensive Automated Security, Backend, WASM,
 * Service Worker, IndexedDB, and Engine Verification Suite.
 *
 * Uses mock DNS, mocked fetch/HTTPS transport, and an ephemeral local Express
 * instance on port 0. Never probes real private infrastructure.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';

import {
  MAX_RATE_BUCKETS,
  buildCspHeader,
  checkRate,
  getClientIpFromHeaders,
  isBlockedHostname,
  isPrivateOrLoopbackIp,
  parseIpv4Strict,
  parseIpv6ToBytes,
  parseTrustProxy,
  resetRateLimitsForTests,
  resolveAndValidatePublicHost,
  validateDnsType,
  validateDomainName,
  validatePublicHttpsUrl,
} from '../netlify/functions/_shared.js';
import * as connFn from '../netlify/functions/connection.js';
import * as pingFn from '../netlify/functions/ping.js';
import * as dlFn from '../netlify/functions/speed-download.js';
import * as ulFn from '../netlify/functions/speed-upload.js';
import * as httpFn from '../netlify/functions/http-check.js';
import * as dnsFn from '../netlify/functions/dns-check.js';
import { createApp } from '../server.js';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    const detail = await fn();
    passed += 1;
    console.log(`PASS | ${name}${detail ? ' — ' + detail : ''}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL | ${name} — ${err && err.stack ? err.message : String(err)}`);
  }
}

async function startTestServer(deps = {}) {
  const app = createApp(deps);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// ============================================================================
// 1. SECURITY UNIT TESTS: IP PARSING, SSRF, DNS REBINDING, PROXY, RATE LIMIT
// ============================================================================

await test('IPv4 strict parser rejects octal/hex/shorthand/overflow', () => {
  assert.deepEqual(parseIpv4Strict('93.184.216.34'), [93, 184, 216, 34]);
  for (const bad of ['0177.0.0.1', '127.1', '0x7f.0.0.1', '2130706433', '256.0.0.1', '1.2.3', '1.2.3.4.5', '']) {
    assert.equal(parseIpv4Strict(bad), null, `expected null for ${bad}`);
  }
});

await test('isPrivateOrLoopbackIp blocks private/loopback/metadata/reserved IPv4 & IPv6', () => {
  const blocked = [
    '127.0.0.1', '127.255.255.254', '0.0.0.0', '0.1.2.3',
    '10.0.0.1', '10.255.255.255',
    '172.16.0.1', '172.31.255.255',
    '192.168.0.1', '192.168.255.255',
    '169.254.169.254', '100.64.0.1', '100.127.255.255',
    '192.0.0.1', '192.0.2.1', '192.88.99.1', '198.18.0.1', '198.51.100.1', '203.0.113.1',
    '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '[::1]',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:a9fe:a9fe', '::ffff:10.0.0.5',
    '::127.0.0.1', '::ffff:0:127.0.0.1',
    'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd12:3456::1', 'fec0::1', 'ff02::1',
    '2001:db8::1', '2001:0000::1', '64:ff9b::127.0.0.1', '2002:7f00:0001::1',
    'not-an-ip', '',
  ];
  for (const ip of blocked) {
    assert.equal(isPrivateOrLoopbackIp(ip), true, `expected blocked: ${ip}`);
  }
  const allowed = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.15.255.255', '172.32.0.1', '2606:4700:4700::1111', '::ffff:93.184.216.34', '2002:5db8:d822::1'];
  for (const ip of allowed) {
    assert.equal(isPrivateOrLoopbackIp(ip), false, `expected allowed: ${ip}`);
  }
  return `blocked=${blocked.length} allowed=${allowed.length}`;
});

await test('parseIpv6ToBytes rejects zone IDs and malformed literals', () => {
  assert.ok(parseIpv6ToBytes('2606:4700:4700::1111'));
  assert.equal(parseIpv6ToBytes('fe80::1%en0'), null);
  assert.equal(parseIpv6ToBytes('1::2::3'), null);
});

await test('isBlockedHostname & validatePublicHttpsUrl block URL bypasses', () => {
  const badUrls = [
    'http://example.com/',
    'ftp://example.com/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@example.com/',
    'https://example.com:8443/',
    'https://localhost/',
    'https://sub.localhost/',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://router.local/',
    'https://internal.corp.internal/',
    'https://127.0.0.1/',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:7f00:1]/',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://127.1/',
    'https://singlelabel/',
    'https://example.com/\r\nInjected: 1',
    'https://example.com/' + 'a'.repeat(600),
    'not-a-url',
    '',
  ];
  for (const u of badUrls) {
    assert.equal(validatePublicHttpsUrl(u).ok, false, `expected rejected URL: ${u}`);
  }
  assert.equal(isBlockedHostname('example.com'), false);
  assert.equal(validatePublicHttpsUrl('https://example.com/health').ok, true);
  return `rejected=${badUrls.length}`;
});

await test('resolveAndValidatePublicHost blocks DNS rebinding & mixed answers', async () => {
  const toLoopback = await resolveAndValidatePublicHost('rebind.example.com', async () => [{ address: '127.0.0.1', family: 4 }]);
  assert.equal(toLoopback.ok, false);

  const toMetadata = await resolveAndValidatePublicHost('meta.example.com', async () => [{ address: '169.254.169.254', family: 4 }]);
  assert.equal(toMetadata.ok, false);

  const toMappedV6 = await resolveAndValidatePublicHost('v6.example.com', async () => [{ address: '::ffff:10.0.0.1', family: 6 }]);
  assert.equal(toMappedV6.ok, false);

  const mixed = await resolveAndValidatePublicHost('mixed.example.com', async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '192.168.1.1', family: 4 },
  ]);
  assert.equal(mixed.ok, false);

  const empty = await resolveAndValidatePublicHost('empty.example.com', async () => []);
  assert.equal(empty.ok, false);

  const good = await resolveAndValidatePublicHost('public.example.com', async () => [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(good.ok, true);
  assert.equal(good.addresses[0].address, '93.184.216.34');
});

await test('parseTrustProxy defaults safely to false and rejects unrestricted true', () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(''), false);
  assert.equal(parseTrustProxy('true'), false);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('loopback'), 'loopback');
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('99'), false);
  assert.deepEqual(parseTrustProxy('10.0.0.1,10.0.0.2'), ['10.0.0.1', '10.0.0.2']);
});

await test('getClientIpFromHeaders ignores spoofed X-Forwarded-For unless opted in', () => {
  delete process.env.TRUST_X_FORWARDED_FOR;
  assert.equal(getClientIpFromHeaders({ 'x-forwarded-for': '1.2.3.4' }), '');
  assert.equal(getClientIpFromHeaders({ 'x-nf-client-connection-ip': '203.0.113.9' }), '203.0.113.9');
  assert.equal(getClientIpFromHeaders({ 'x-nf-client-connection-ip': 'not-an-ip' }), '');
  process.env.TRUST_X_FORWARDED_FOR = 'true';
  assert.equal(getClientIpFromHeaders({ 'x-forwarded-for': '9.9.9.9, 8.8.8.8' }), '8.8.8.8');
  delete process.env.TRUST_X_FORWARDED_FOR;
});

await test('validateDomainName and validateDnsType enforce strict inputs', () => {
  assert.equal(validateDomainName('example.com').ok, true);
  assert.equal(validateDomainName('localhost').ok, false);
  assert.equal(validateDomainName('bad domain.com').ok, false);
  assert.equal(validateDnsType('A').ok, true);
  assert.equal(validateDnsType('AAAA').ok, true);
  assert.equal(validateDnsType('TXT').ok, false);
  assert.equal(validateDnsType('ANY').ok, false);
});

await test('checkRate enforces fixed window & Retry-After & bounded memory', () => {
  resetRateLimitsForTests();
  const r1 = checkRate('k1', 2, 10_000);
  const r2 = checkRate('k1', 2, 10_000);
  const r3 = checkRate('k1', 2, 10_000);
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r3.allowed, false);
  assert.ok(r3.retryAfterSec >= 1);
  assert.ok(MAX_RATE_BUCKETS >= 1000);
  resetRateLimitsForTests();
});

await test('buildCspHeader enforces strict script-src without unsafe-inline', () => {
  const csp = buildCspHeader();
  assert.ok(csp.includes("script-src 'self' 'wasm-unsafe-eval'"));
  assert.ok(!csp.match(/script-src[^;]*unsafe-inline/));
  assert.ok(csp.includes("object-src 'none'"));
});

// ============================================================================
// 2. EXPRESS INTEGRATION TESTS (EPHEMERAL PORT + MOCK DNS/HTTPS/FETCH)
// ============================================================================

await test('Express integration: headers, spoof resistance, private file blocking, and all routes', async () => {
  resetRateLimitsForTests();
  let hopCall = 0;
  const srv = await startTestServer({
    trustProxy: false,
    lookupFn: async (host) => {
      if (host === 'rebind.test.example') return [{ address: '127.0.0.1', family: 4 }];
      if (host === 'private-hop.example') return [{ address: '10.0.0.5', family: 4 }];
      return [{ address: '93.184.216.34', family: 4 }];
    },
    httpRequestFn: async (parsedUrl, pinnedAddr, opts) => {
      // Confirm socket-pinning received validated public IP
      assert.equal(pinnedAddr.address, '93.184.216.34');
      if (parsedUrl.hostname === 'redir-private.example') {
        return { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data/' } };
      }
      if (parsedUrl.hostname === 'redir-proto-rel.example') {
        return { status: 302, headers: { location: '//127.0.0.1/secret' } };
      }
      if (parsedUrl.hostname === 'redir-downgrade.example') {
        return { status: 302, headers: { location: 'http://example.com/' } };
      }
      if (parsedUrl.hostname === 'redir-loop.example') {
        hopCall += 1;
        return { status: 302, headers: { location: `https://redir-loop.example/hop-${hopCall}` } };
      }
      if (parsedUrl.hostname === 'redir-rebind.example') {
        return { status: 302, headers: { location: 'https://private-hop.example/' } };
      }
      if (parsedUrl.hostname === 'method405.example' && opts.method === 'HEAD') {
        return { status: 405, headers: {} };
      }
      if (parsedUrl.hostname === 'timeout.example') {
        const e = new Error('Timeout');
        e.name = 'AbortError';
        throw e;
      }
      if (parsedUrl.hostname === 'status502.example') {
        return { status: 502, headers: {} };
      }
      return { status: 200, headers: { 'content-type': 'text/html', 'content-length': '1250' } };
    },
    fetchFn: async (url) => {
      if (String(url).includes('dns.google/resolve')) {
        return new Response('not-a-valid-doh-object', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).includes('cloudflare-dns.com')) {
        return new Response(JSON.stringify({ Status: 0, Answer: [{ data: '93.184.216.34', TTL: 60, type: 1 }] }), {
          status: 200,
          headers: { 'content-type': 'application/dns-json' },
        });
      }
      if (String(url).includes('dns.quad9.net')) {
        return new Response(JSON.stringify({ invalid: true }), { status: 200 });
      }
      if (String(url).includes('quad9.net')) {
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      }
      return new Response('', { status: 200 });
    },
  });

  try {
    // HTML + CSP + no X-Frame-Options
    const rootRes = await fetch(`${srv.base}/`);
    assert.equal(rootRes.status, 200);
    const csp = rootRes.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("script-src 'self' 'wasm-unsafe-eval'"));
    assert.equal(rootRes.headers.get('x-frame-options'), null);
    assert.equal(rootRes.headers.get('cross-origin-resource-policy'), 'same-origin');

    // Extracted app script served
    assert.equal((await fetch(`${srv.base}/js/aether-app.js?v=7`)).status, 200);

    // Private files blocked
    for (const priv of ['/server.js', '/package.json', '/Cargo.toml', '/netlify.toml', '/netlify/functions/_shared.js', '/tests/run-all.mjs']) {
      assert.equal((await fetch(`${srv.base}${priv}`)).status, 404, `expected 404 for ${priv}`);
    }

    // /api/connection ignores spoofed X-Forwarded-For
    const conn = await (await fetch(`${srv.base}/api/connection`, { headers: { 'X-Forwarded-For': '1.2.3.4' } })).json();
    assert.equal(conn.ip, '127.0.0.1');
    assert.equal(conn.ssrfMode, 'socket-pinned-dns');

    // /api/ping honestly labels HTTP probe
    const pingEcho = await (await fetch(`${srv.base}/api/ping?target=echo`)).json();
    assert.equal(pingEcho.probeKind, 'http');
    assert.equal(pingEcho.isIcmp, false);
    assert.equal((await fetch(`${srv.base}/api/ping?target=invalid`)).status, 400);
    assert.equal((await fetch(`${srv.base}/api/ping?target=echo&target=8.8.8.8`)).status, 400); // array param rejected!
    const pingTimeout = await (await fetch(`${srv.base}/api/ping?target=quad9`)).json();
    assert.equal(pingTimeout.ok, false);
    assert.equal(pingTimeout.error, 'Timeout');

    // /api/http-check: DNS rebinding, redirect-to-private, redirect-to-rebind, redirect loop, 405 fallback, 502, timeout
    const rebindRes = await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://rebind.test.example/')}`);
    assert.equal(rebindRes.status, 400);

    const redirPriv = await (await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://redir-private.example/')}`)).json();
    assert.equal(redirPriv.ok, false);
    assert.ok(redirPriv.error.includes('Blocked redirect'));

    const redirProtoRel = await (await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://redir-proto-rel.example/')}`)).json();
    assert.equal(redirProtoRel.ok, false);
    assert.ok(redirProtoRel.error.includes('Blocked redirect'));

    const redirDowngrade = await (await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://redir-downgrade.example/')}`)).json();
    assert.equal(redirDowngrade.ok, false);
    assert.ok(redirDowngrade.error.includes('Blocked redirect'));

    const redirRebind = await (await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://redir-rebind.example/')}`)).json();
    assert.equal(redirRebind.ok, false);
    assert.ok(redirRebind.error.includes('Blocked redirect'));

    const redirLoop = await (await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://redir-loop.example/')}`)).json();
    assert.equal(redirLoop.ok, false);
    assert.ok(redirLoop.error.includes('Too many redirects'));

    const ok405 = await (await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://method405.example/')}`)).json();
    assert.equal(ok405.ok, true);
    assert.equal(ok405.status, 200);

    const status502 = await (await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://status502.example/')}`)).json();
    assert.equal(status502.ok, false);
    assert.equal(status502.status, 502);

    const timedOut = await (await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://timeout.example/')}`)).json();
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error, 'Timeout');

    // /api/dns-check: ok, invalid type, malformed JSON
    const dnsOk = await (await fetch(`${srv.base}/api/dns-check?provider=cloudflare&name=example.com&type=A`)).json();
    assert.equal(dnsOk.ok, true);
    assert.equal(dnsOk.answers[0].data, '93.184.216.34');
    assert.equal((await fetch(`${srv.base}/api/dns-check?provider=cloudflare&name=example.com&type=TXT`)).status, 400);
    const dnsBadJson = await (await fetch(`${srv.base}/api/dns-check?provider=quad9&name=example.com&type=A`)).json();
    assert.equal(dnsBadJson.ok, false);
    assert.equal(dnsBadJson.error, 'Malformed DoH JSON response');

    // /api/speedtest/download
    const dlRes = await fetch(`${srv.base}/api/speedtest/download?size=512kb`);
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('content-encoding'), 'identity');
    assert.equal((await dlRes.arrayBuffer()).byteLength, 524288);
    assert.equal((await fetch(`${srv.base}/api/speedtest/download?size=invalid`)).status, 400);

    // /api/speedtest/upload: honest response (mbps: null, verified bytes) + oversized rejection
    const ulRes = await fetch(`${srv.base}/api/speedtest/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(8192),
    });
    assert.equal(ulRes.status, 200);
    const ulJson = await ulRes.json();
    assert.equal(ulJson.bytes, 8192);
    assert.equal(ulJson.mbps, null);
    assert.equal(ulJson.timingSource, 'client-required');

    // Rate limiting check on /api/http-check (we already sent 7 requests above, max is 10 per 10s)
    let hit429 = false;
    let retryAfter = null;
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${srv.base}/api/http-check?url=${encodeURIComponent('https://ok.example/')}`);
      if (r.status === 429) {
        hit429 = true;
        retryAfter = r.headers.get('retry-after');
        break;
      }
    }
    assert.equal(hit429, true, 'expected 429 rate limit');
    assert.ok(retryAfter, 'expected Retry-After header on 429');
  } finally {
    await srv.close();
  }
  return 'all routes + SSRF + rebinding + rate-limit + CSP passed';
});

// ============================================================================
// 3. NETLIFY FUNCTION HANDLER TESTS
// ============================================================================

await test('Netlify Functions: connection, ping, download, upload, http-check, dns-check', async () => {
  resetRateLimitsForTests();
  const c = await connFn.handler({ httpMethod: 'GET', headers: { 'x-nf-client-connection-ip': '203.0.113.5' } });
  assert.equal(c.statusCode, 200);
  const cBody = JSON.parse(c.body);
  assert.equal(cBody.ssrfMode, 'preflight-dns');
  assert.equal(cBody.ip, '203.0.113.5');

  const p = await pingFn.handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { target: 'echo' } });
  assert.equal(JSON.parse(p.body).isIcmp, false);
  assert.equal((await pingFn.handler({ httpMethod: 'POST', headers: {} })).statusCode, 405);

  const dl = await dlFn.handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { size: '512kb' } });
  assert.equal(dl.statusCode, 200);
  assert.equal(Buffer.from(dl.body, 'base64').length, 524288);
  assert.equal((await dlFn.handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { size: '10mb' } })).statusCode, 400);

  const ul = await ulFn.handler({
    httpMethod: 'POST',
    headers: {},
    body: Buffer.alloc(2048).toString('base64'),
    isBase64Encoded: true,
  });
  assert.equal(ul.statusCode, 200);
  const ulBody = JSON.parse(ul.body);
  assert.equal(ulBody.bytes, 2048);
  assert.equal(ulBody.mbps, null);
  assert.equal(ulBody.timingSource, 'client-required');
  assert.equal((await ulFn.handler({ httpMethod: 'POST', headers: {}, body: 'x'.repeat(6 * 1024 * 1024), isBase64Encoded: false })).statusCode, 413);

  const hcRebind = await httpFn.handler(
    { httpMethod: 'GET', headers: {}, queryStringParameters: { url: 'https://rebind.example/' } },
    { lookupFn: async () => [{ address: '127.0.0.1', family: 4 }] }
  );
  assert.equal(hcRebind.statusCode, 400);

  const hcRedirLoop = await httpFn.handler(
    { httpMethod: 'GET', headers: {}, queryStringParameters: { url: 'https://loop.example/' } },
    {
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: async () => new Response('', { status: 302, headers: { location: 'https://loop.example/next' } }),
    }
  );
  assert.ok(JSON.parse(hcRedirLoop.body).error.includes('Too many redirects'));

  const dcBadType = await dnsFn.handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { provider: 'cloudflare', name: 'example.com', type: 'MX' } });
  assert.equal(dcBadType.statusCode, 400);

  const dcOversized = await dnsFn.handler(
    { httpMethod: 'GET', headers: {}, queryStringParameters: { provider: 'cloudflare', name: 'example.com', type: 'A' } },
    { fetchFn: async () => new Response('x'.repeat(70000), { status: 200 }) }
  );
  assert.equal(JSON.parse(dcOversized.body).error, 'Oversized DoH response');
});

// ============================================================================
// 4. WASM BINARY & GUARDED RUNTIME WRAPPER TESTS
// ============================================================================

await test('WASM binary exports & mathematical reference cases', async () => {
  const buf = fs.readFileSync('wasm/aether_core.wasm');
  const mod = await WebAssembly.compile(buf);
  assert.equal(WebAssembly.Module.imports(mod).length, 0, 'standalone WASM must have zero imports');
  const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
  for (const fn of ['compute_stability', 'compute_jitter', 'compute_mbps', 'compute_loss_pct']) {
    assert.ok(exportNames.includes(fn), `missing export ${fn}`);
  }
  const inst = await WebAssembly.instantiate(mod, {});
  const e = inst.exports;
  assert.equal(e.compute_stability(20, 4, 0), 96);
  assert.equal(e.compute_stability(2000, 500, 100), 0);
  assert.equal(e.compute_stability(0, 0, 0), 100);
  assert.equal(e.compute_jitter(10, 50, 30), 14);
  assert.ok(Math.abs(e.compute_mbps(1_048_576, 1000) - 8.388608) < 0.001);
  assert.equal(e.compute_mbps(1_048_576, 0), 0);
  assert.equal(e.compute_loss_pct(10, 2), 20);
  assert.equal(e.compute_loss_pct(0, 0), 0);
  assert.equal(e.compute_loss_pct(10, 15), 100);
  return `${buf.length} B, 0 imports, 4 exports verified`;
});

await test('aether-runtime.js WASM wrapper guards NaN/negative + IDB backup validation', async () => {
  const code = fs.readFileSync('js/aether-runtime.js', 'utf8');
  const sandbox = {
    console, Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp, Error, Map, Set, Promise, URL,
    WebAssembly,
    navigator: {},
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'js/aether-runtime.js' });

  const rt = sandbox.AetherRuntime;
  assert.equal(rt.WasmCore.computeStability(NaN, -5, Infinity), 100);
  assert.equal(rt.WasmCore.computeJitter(NaN, 20, 10), 4);
  assert.equal(rt.WasmCore.computeMbps(NaN, 1000), 0);
  assert.equal(rt.WasmCore.computeMbps(1000, -5), 0);
  assert.equal(rt.WasmCore.computeLossPct(NaN, 5), 0);
  assert.equal(rt.WasmCore.computeLossPct(10, -2), 0);

  // Backup validation rejects invalid schema & prototype pollution keys
  const badSchema = await rt.IDBStore.importBackup({ schemaVersion: 99, stores: {} });
  assert.equal(badSchema.ok, false);
  const protoPoll = await rt.IDBStore.importBackup(JSON.parse('{"schemaVersion":2,"stores":{"__proto__":{"polluted":true}}}'));
  assert.equal(protoPoll.ok, false);
  assert.equal(({}).polluted, undefined);
});

// ============================================================================
// 5. SERVICE WORKER CACHE ISOLATION TEST
// ============================================================================

await test('sw.js strictly isolates cache cleanup to aether-offline-* prefix', async () => {
  const swCode = fs.readFileSync('sw.js', 'utf8');
  const deleted = [];
  const fakeCaches = new Map([
    ['aether-offline-v5', {}],
    ['aether-offline-v6', {}],
    ['aether-offline-v7', {}],
    ['unrelated-other-app-v1', {}],
  ]);
  const listeners = new Map();
  const selfObj = {
    location: { origin: 'https://example.test' },
    skipWaiting: async () => {},
    clients: {
      claim: async () => {},
      matchAll: async () => [],
    },
    addEventListener: (name, fn) => listeners.set(name, fn),
  };
  const sandbox = {
    self: selfObj,
    console, Date, Math, JSON, Object, Array, Number, String, Boolean, Promise, URL, Request, Response,
    caches: {
      keys: async () => Array.from(fakeCaches.keys()),
      delete: async (k) => { deleted.push(k); fakeCaches.delete(k); return true; },
      open: async () => ({ put: async () => {}, keys: async () => [], match: async () => null }),
      match: async () => null,
    },
    fetch: async () => new Response('ok', { status: 200 }),
  };
  vm.createContext(sandbox);
  vm.runInContext(swCode, sandbox, { filename: 'sw.js' });

  // Activate cleans old aether-offline-* caches ONLY
  let waitPromise = null;
  listeners.get('activate')({ waitUntil: (p) => { waitPromise = p; } });
  await waitPromise;
  assert.ok(fakeCaches.has('unrelated-other-app-v1'), 'unrelated cache MUST remain untouched');
  assert.ok(fakeCaches.has('aether-offline-v7'), 'current cache MUST remain');
  assert.ok(!fakeCaches.has('aether-offline-v5') && !fakeCaches.has('aether-offline-v6'));

  // CLEAR_CACHE removes current aether cache ONLY, still preserves unrelated cache
  let msgPromise = null;
  const messages = [];
  listeners.get('message')({
    ports: [{ postMessage: (m) => messages.push(m) }],
    data: { type: 'CLEAR_CACHE' },
    waitUntil: (p) => { msgPromise = p; },
  });
  await msgPromise;
  assert.ok(fakeCaches.has('unrelated-other-app-v1'), 'CLEAR_CACHE must NOT delete unrelated cache');
  assert.ok(!fakeCaches.has('aether-offline-v7'));
  assert.equal(messages[0].ok, true);
});

// ============================================================================
// 6. ENGINE & STATIC SECURITY AUDIT CHECKS
// ============================================================================

await test('js/aod-engines.js quality, diagnostics, bufferbloat, alerts, CSV escaping', () => {
  const code = fs.readFileSync('js/aod-engines.js', 'utf8');
  const sandbox = {
    console, Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp, Error, Map, Set,
    crypto: globalThis.crypto,
    navigator: { onLine: true },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'js/aod-engines.js' });
  const E = sandbox.AodEngines;

  assert.equal(E.QualityEngine.evaluate({ avgRtt: 20, jitter: 3, sent: 10, lossPct: 0, lastDownMbps: 150, lastUpMbps: 40, online: true }).length, 7);
  assert.equal(E.DiagnosticsEngine.analyze({ online: false })[0].title, 'Offline state');
  assert.equal(E.BufferbloatEngine.grade(20, 25, 28).grade, 'A+');
  assert.equal(E.BufferbloatEngine.grade(20, 260, 290).grade, 'F');

  const now = Date.now();
  const rules = E.DEFAULT_ALERT_RULES.map((r) => ({ ...r, enabled: true }));
  const fired = E.AlertEngine.evaluate(rules, {
    justWentOffline: true, lastRtt: 500, jitter: 80, sent: 5, lossPct: 20,
    freshDownload: true, lastDownMbps: 0.5, freshUpload: true, lastUpMbps: 0.2,
    targetError: 'timeout', monitorError: '502', testDataMB: 999,
  }, now);
  assert.equal(fired.length, 9);
  assert.equal(E.AlertEngine.evaluate(rules, { justWentOffline: true, lastRtt: 500, sent: 5 }, now + 1000).length, 0);

  const summary = E.ReportEngine.summarize(
    [{ timestamp: now, targetId: 'echo', targetLabel: '=SUM(1+1)', ok: true, rttMs: 12, source: 'LIVE' }],
    [],
    { range: '7d' },
    []
  );
  const csv = E.ReportEngine.toCSV(summary);
  assert.ok(csv.includes(`"'=SUM(1+1)"`), 'CSV formula escaping missing');
});

await test('Static security audit: zero inline <script>, zero innerHTML/eval/ipify/Google Fonts', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.equal((html.match(/<script(?![^>]*\bsrc=)[^>]*>/gi) || []).length, 0, 'unexpected inline <script>');
  assert.equal((html.match(/\bon(click|change|input|submit|load|error)=/gi) || []).length, 0, 'unexpected inline event handler');

  const files = ['index.html', 'js/aether-runtime.js', 'js/aod-engines.js', 'js/aod-views.js', 'js/aether-app.js', 'sw.js'];
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    // Strip single-line comment references so doc comments mentioning "zero innerHTML" don't false-positive
    const codeOnly = content.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/\.(innerHTML|outerHTML)\s*=/.test(codeOnly), `unsafe HTML sink in ${f}`);
    assert.ok(!/\b(document\.write|insertAdjacentHTML|eval)\s*\(/.test(codeOnly), `unsafe sink in ${f}`);
    assert.ok(!/api\.ipify\.org/i.test(codeOnly), `unexpected ipify.org reference in ${f}`);
    assert.ok(!/fonts\.googleapis\.com/i.test(codeOnly), `unexpected Google Fonts CDN in ${f}`);
  }
});

console.log(`\nTEST SUMMARY: ${passed} passed, ${failed} failed (total ${passed + failed})`);
if (failed > 0) process.exitCode = 1;
