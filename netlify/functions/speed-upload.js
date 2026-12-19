import { performance } from 'perf_hooks';
import { NETLIFY_MAX_BODY_BYTES, allowRate, getClientIpFromHeaders, getCorsHeaders, jsonResponse } from './_shared.js';

export async function handler(event) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'Method not allowed. Use POST.' }, origin);
  }
  const ip = getClientIpFromHeaders(event.headers) || 'unknown';
  if (!allowRate(`nf-ul:${ip}`, 6, 15_000)) {
    return jsonResponse(429, { ok: false, error: 'Too many speed tests. Please wait a moment.' }, origin);
  }

  const start = performance.now();
  const rawBody = event.body || '';
  const bytes = event.isBase64Encoded
    ? Buffer.byteLength(rawBody, 'base64')
    : Buffer.byteLength(rawBody, 'utf8');

  if (bytes > NETLIFY_MAX_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: 'Upload payload exceeds 5MB serverless limit.' }, origin);
  }

  const elapsedSec = Math.max((performance.now() - start) / 1000, 0.001);
  return jsonResponse(200, {
    ok: true,
    bytes,
    durationMs: Math.round(elapsedSec * 1000),
    mbps: Number(((bytes * 8) / elapsedSec / 1_000_000).toFixed(2)),
    runtime: 'netlify-function',
  }, origin);
}
