/**
 * Meta webhook X-Hub-Signature-256 verification (HMAC-SHA256 of raw body).
 */

import crypto from 'node:crypto'

/**
 * @param {Buffer | string} rawBody
 * @param {string | undefined} signatureHeader
 * @param {string} appSecret
 */
export function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  const secret = String(appSecret || '').trim()
  if (!secret) {
    return { ok: false, error: 'META_APP_SECRET not configured' }
  }
  const header = String(signatureHeader || '').trim()
  if (!header.startsWith('sha256=')) {
    return { ok: false, error: 'Missing or invalid X-Hub-Signature-256' }
  }
  const expected = header.slice('sha256='.length)
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8')
  const digest = crypto.createHmac('sha256', secret).update(bodyBuf).digest('hex')
  const a = Buffer.from(digest, 'hex')
  const b = Buffer.from(expected, 'hex')
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Signature mismatch' }
  }
  return { ok: true }
}

/**
 * Soft mode for local lab without Meta secret: allow if WHATSAPP_WEBHOOK_SKIP_SIGNATURE=1.
 */
export function shouldSkipSignatureVerify() {
  return String(process.env.WHATSAPP_WEBHOOK_SKIP_SIGNATURE || '').trim() === '1'
}
