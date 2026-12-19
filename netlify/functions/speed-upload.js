import { performance } from 'perf_hooks';
import { NETLIFY_MAX_BODY_BYTES, checkRate, getClientIpFromHeaders, getCorsHeaders, jsonResponse } from './_shared.js';

export async function handler(event) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'Method not allowed. Use POST.' }, origin);
  }
  const ip = getClientIpFromHeaders(event.headers) || 'unknown';
  const rl = checkRate(`nf-ul:${ip}`, 6, 15_000);
  if (!rl.allowed) {
    return jsonResponse(
      429,
      { ok: false, error: 'Too many speed tests. Please wait a moment.' },
      origin,
      { 'Retry-After': String(rl.retryAfterSec) }
    );
  }

  const start = performance.now();
  const rawBody = typeof event.body === 'string' ? event.body : '';
  const bytes = event.isBase64Encoded
    ? Buffer.byteLength(rawBody, 'base64')
    : Buffer.byteLength(rawBody, 'utf8');

  if (bytes > NETLIFY_MAX_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: 'Upload payload exceeds 5MB serverless limit.' }, origin);
  }

  // Netlify Functions receive already-buffered bodies, so server execution time does
  // NOT represent network upload duration. Return verified byte count and let the
  // browser calculate throughput from its client-side XHR upload lifecycle.
  const serverProcessMs = Math.max(0, Math.round(performance.now() - start));
  return jsonResponse(200, {
    ok: true,
    bytes,
    serverProcessMs,
    serverReceiveMs: null,
    mbps: null,
    timingSource: 'client-required',
    runtime: 'netlify-function',
    note: 'Throughput must be computed client-side from upload transmission duration.',
  }, origin);
}
