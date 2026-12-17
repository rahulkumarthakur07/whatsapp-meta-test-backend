/**
 * TikTok webhook TikTok-Signature verification.
 * Header: "t=<unix>,s=<hmac-sha256-hex>"
 * signed_payload = `${timestamp}.${rawJsonBody}`
 */

import crypto from 'node:crypto'

/**
 * @param {Buffer | string} rawBody
 * @param {string | undefined} signatureHeader
 * @param {string} clientSecret
 * @param {{ maxSkewSeconds?: number }} [opts]
 */
export function verifyTikTokSignature(rawBody, signatureHeader, clientSecret, opts = {}) {
  const secret = String(clientSecret || '').trim()
  if (!secret) {
    return { ok: false, error: 'TikTok client secret not configured' }
  }
  const header = String(signatureHeader || '').trim()
  if (!header) {
    return { ok: false, error: 'Missing TikTok-Signature header' }
  }

  /** @type {Record<string, string>} */
  const parts = {}
  for (const piece of header.split(',')) {
    const idx = piece.indexOf('=')
    if (idx <= 0) continue
    const key = piece.slice(0, idx).trim()
    const value = piece.slice(idx + 1).trim()
    if (key && value) parts[key] = value
  }

  const timestamp = parts.t
  const signature = parts.s
  if (!timestamp || !signature) {
    return { ok: false, error: 'Invalid TikTok-Signature format' }
  }

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '')
  const signedPayload = `${timestamp}.${bodyStr}`
  const digest = crypto.createHmac('sha256', secret).update(signedPayload, 'utf8').digest('hex')

  const a = Buffer.from(digest, 'hex')
  const b = Buffer.from(signature, 'hex')
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'TikTok signature mismatch' }
  }

  const maxSkew = Number(opts.maxSkewSeconds ?? 300)
  const ts = Number(timestamp)
  if (Number.isFinite(ts) && maxSkew > 0) {
    const skew = Math.abs(Math.floor(Date.now() / 1000) - ts)
    if (skew > maxSkew) {
      return { ok: false, error: `TikTok signature timestamp skew too large (${skew}s)` }
    }
  }

  return { ok: true, timestamp: ts }
}

/**
 * Soft mode for local lab without TikTok secret: allow if TIKTOK_WEBHOOK_SKIP_SIGNATURE=1.
 */
export function shouldSkipTikTokSignatureVerify() {
  return String(process.env.TIKTOK_WEBHOOK_SKIP_SIGNATURE || '').trim() === '1'
}
