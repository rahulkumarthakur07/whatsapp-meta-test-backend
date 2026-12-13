/**
 * Resolve the public API origin used for WhatsApp webhooks / callback URLs.
 *
 * Important: the frontend (e.g. https://yetiwize.com) is NOT the public base.
 * Only the backend host (e.g. https://whatsapp-meta-api.onrender.com) is.
 * Never adopt browser Origin / X-Lab-Public-Origin — those are the UI site.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

/** @type {AsyncLocalStorage<{ publicBaseUrl: string }>} */
export const publicBaseContext = new AsyncLocalStorage()

/**
 * @param {string | undefined | null} value
 */
export function normalizeOrigin(value) {
  if (!value || typeof value !== 'string') return ''
  try {
    const u = new URL(value.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.origin.replace(/\/$/, '')
  } catch {
    return ''
  }
}

/**
 * @param {string | undefined | null} value
 */
export function isLocalOrigin(value) {
  const origin = normalizeOrigin(value) || String(value || '').replace(/\/$/, '')
  if (!origin) return true
  try {
    const host = new URL(origin).hostname
    return host === 'localhost' || host === '127.0.0.1' || host === '::1'
  } catch {
    return /^(localhost|127\.0\.0\.1|::1)(:\d+)?$/i.test(origin)
  }
}

/**
 * Frontend marketing/UI hosts that must never become the webhook public base.
 * @param {string | undefined | null} value
 */
export function isFrontendOnlyOrigin(value) {
  const origin = normalizeOrigin(value)
  if (!origin) return false
  try {
    const host = new URL(origin).hostname.toLowerCase()
    return (
      host === 'yetiwize.com' ||
      host === 'www.yetiwize.com' ||
      host.endsWith('.yetiwize.com') ||
      host === 'localhost' ||
      host === '127.0.0.1'
    )
  } catch {
    return false
  }
}

/**
 * Pick the best public API base from candidates (first non-local, non-frontend wins).
 * @param {...(string | undefined | null)} candidates
 */
export function pickBestPublicBase(...candidates) {
  /** @type {string[]} */
  const normalized = []
  for (const c of candidates) {
    const n = normalizeOrigin(c)
    if (!n) continue
    if (isFrontendOnlyOrigin(n)) continue
    normalized.push(n)
  }
  const publicOne = normalized.find((o) => !isLocalOrigin(o))
  if (publicOne) return publicOne
  return normalized[0] || ''
}

/**
 * Detect the API host from proxy headers / Host — never from browser Origin.
 * @param {import('express').Request} req
 */
export function detectPublicBaseFromRequest(req) {
  const forwardedHost = String(req.get('x-forwarded-host') || '')
    .split(',')[0]
    .trim()
  const host = forwardedHost || String(req.get('host') || '').trim()
  if (!host) return ''

  // If Host is only the internal Node bind (localhost:3001) behind a reverse proxy
  // without X-Forwarded-Host, do not treat that as the public API domain.
  if (/^(localhost|127\.0\.0\.1|::1)(:\d+)?$/i.test(host) && !forwardedHost) {
    return ''
  }

  const forwardedProto = String(req.get('x-forwarded-proto') || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
  const proto =
    forwardedProto === 'http' || forwardedProto === 'https'
      ? forwardedProto
      : req.secure
        ? 'https'
        : 'http'

  const detected = normalizeOrigin(`${proto}://${host}`)
  if (isFrontendOnlyOrigin(detected)) return ''
  return detected
}

/**
 * @param {string} fallback
 */
export function getRequestPublicBaseUrl(fallback) {
  const fromCtx = publicBaseContext.getStore()?.publicBaseUrl
  if (fromCtx) return fromCtx.replace(/\/$/, '')
  return String(fallback || '').replace(/\/$/, '')
}

/**
 * Only adopt a detected API host. Never overwrite a saved API URL with the frontend.
 * @param {string} current
 * @param {string} detected
 */
export function shouldAdoptPublicBase(current, detected) {
  const next = normalizeOrigin(detected)
  if (!next) return false
  if (isFrontendOnlyOrigin(next)) return false
  const cur = normalizeOrigin(current) || current
  if (next === cur) return false

  const nextLocal = isLocalOrigin(next)
  const curLocal = !cur || isLocalOrigin(cur)

  // Adopt a real public API host when current is empty/local.
  if (!nextLocal && curLocal) return true
  // Allow local port changes only when current is also local.
  if (nextLocal && curLocal) return true
  // Do not overwrite a saved public API URL with another guessed host.
  return false
}
