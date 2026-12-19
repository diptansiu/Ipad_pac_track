import crypto from 'crypto';
import { SPEED_SIZES, NETLIFY_MAX_BODY_BYTES, checkRate, getClientIpFromHeaders, getCorsHeaders, jsonResponse } from './_shared.js';

const CHUNK = crypto.randomBytes(64 * 1024);

export async function handler(event) {
  const origin = event.headers?.origin || '';
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: getCorsHeaders(origin), body: '' };
  }
  if (event.httpMethod && event.httpMethod !== 'GET') {
    return jsonResponse(405, { ok: false, error: 'Method not allowed. Use GET.' }, origin);
  }
  const ip = getClientIpFromHeaders(event.headers) || 'unknown';
  const rl = checkRate(`nf-dl:${ip}`, 6, 15_000);
  if (!rl.allowed) {
    return jsonResponse(
      429,
      { ok: false, error: 'Too many speed tests. Please wait a moment.' },
      origin,
      { 'Retry-After': String(rl.retryAfterSec) }
    );
  }

  const sizeKey = String(event.queryStringParameters?.size ?? '1mb').trim().toLowerCase();
  const totalBytes = SPEED_SIZES.get(sizeKey);
  if (!totalBytes) {
    return jsonResponse(400, { ok: false, error: 'Invalid size. Use 512kb, 1mb, or 5mb.' }, origin);
  }
  if (totalBytes > NETLIFY_MAX_BODY_BYTES) {
    return jsonResponse(400, {
      ok: false,
      error: 'Netlify Functions cap single-response payloads at 5MB. Choose 512KB, 1MB, or 5MB, or point API Base URL to a Node host.',
    }, origin);
  }

  const chunks = [];
  let remaining = totalBytes;
  while (remaining > 0) {
    const take = Math.min(CHUNK.length, remaining);
    chunks.push(take === CHUNK.length ? CHUNK : CHUNK.subarray(0, take));
    remaining -= take;
  }
  const payload = Buffer.concat(chunks, totalBytes);

  return {
    statusCode: 200,
    isBase64Encoded: true,
    headers: {
      ...getCorsHeaders(origin),
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(totalBytes),
      'Content-Encoding': 'identity',
      'X-Payload-Bytes': String(totalBytes),
    },
    body: payload.toString('base64'),
  };
}
