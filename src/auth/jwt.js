import crypto from 'node:crypto'

function getSecret() {
  const secret = String(process.env.LAB_JWT_SECRET || '').trim()
  if (secret) return secret
  // Dev fallback — set LAB_JWT_SECRET in production / Render
  return 'lab-dev-jwt-secret-change-me'
}

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function b64urlJson(obj) {
  return b64url(JSON.stringify(obj))
}

/**
 * @param {object} payload
 * @param {{ expiresInSec?: number }} [opts]
 */
export function signJwt(payload, opts = {}) {
  const header = { alg: 'HS256', typ: 'JWT' }
  const now = Math.floor(Date.now() / 1000)
  const body = {
    ...payload,
    iat: now,
    exp: now + (opts.expiresInSec || 60 * 60 * 24 * 7),
  }
  const data = `${b64urlJson(header)}.${b64urlJson(body)}`
  const sig = crypto.createHmac('sha256', getSecret()).update(data).digest('base64url')
  return `${data}.${sig}`
}

/**
 * @param {string} token
 */
export function verifyJwt(token) {
  const raw = String(token || '').trim()
  const parts = raw.split('.')
  if (parts.length !== 3) return { ok: false, error: 'Invalid token' }
  const [h, p, s] = parts
  const data = `${h}.${p}`
  const expected = crypto.createHmac('sha256', getSecret()).update(data).digest('base64url')
  const a = Buffer.from(s)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Invalid signature' }
  }
  try {
    const json = Buffer.from(p.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    const payload = JSON.parse(json)
    if (payload.exp && Number(payload.exp) < Math.floor(Date.now() / 1000)) {
      return { ok: false, error: 'Token expired' }
    }
    return { ok: true, payload }
  } catch {
    return { ok: false, error: 'Invalid payload' }
  }
}
