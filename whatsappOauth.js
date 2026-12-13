/**
 * WhatsApp Embedded Signup helpers (Facebook Login for Business).
 * Browser runs FB.login(config_id); server exchanges code for a business token.
 */

const DEFAULT_API_VERSION = 'v21.0'

/**
 * @param {object} opts
 * @param {string} opts.appId
 * @param {string} opts.appSecret
 * @param {string} opts.code
 * @param {string} [opts.apiVersion]
 */
export async function exchangeEmbeddedSignupCode(opts) {
  const appId = String(opts.appId || '').trim()
  const appSecret = String(opts.appSecret || '').trim()
  const code = String(opts.code || '').trim()
  const apiVersion = String(opts.apiVersion || process.env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION)
    .replace(/^\/+|\/+$/g, '')

  if (!appId || !appSecret) {
    return { ok: false, error: 'META_APP_ID and META_APP_SECRET are required for OAuth' }
  }
  if (!code) {
    return { ok: false, error: 'OAuth code is required' }
  }

  const params = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    code,
  })
  const url = `https://graph.facebook.com/${apiVersion}/oauth/access_token?${params}`
  const response = await fetch(url)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    return {
      ok: false,
      error: body?.error?.message || `Token exchange failed (${response.status})`,
      meta: body,
    }
  }
  const accessToken = String(body.access_token || '').trim()
  if (!accessToken) {
    return { ok: false, error: 'No access_token in OAuth response', meta: body }
  }
  return {
    ok: true,
    accessToken,
    expiresIn: body.expires_in ?? null,
    meta: body,
  }
}

/**
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {string} opts.phoneNumberId
 * @param {string} [opts.apiVersion]
 */
export async function fetchPhoneDetails(opts) {
  const token = String(opts.accessToken || '').trim()
  const phoneNumberId = String(opts.phoneNumberId || '').trim()
  const apiVersion = String(opts.apiVersion || process.env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION)
    .replace(/^\/+|\/+$/g, '')
  if (!token || !phoneNumberId) {
    return { ok: false, error: 'accessToken and phoneNumberId required' }
  }
  const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    return {
      ok: false,
      error: body?.error?.message || `Phone lookup failed (${response.status})`,
      meta: body,
    }
  }
  return {
    ok: true,
    phoneNumberId: body.id || phoneNumberId,
    displayPhoneNumber: body.display_phone_number || null,
    verifiedName: body.verified_name || null,
    meta: body,
  }
}

/**
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {string} opts.wabaId
 * @param {string} [opts.apiVersion]
 */
export async function subscribeWabaApps(opts) {
  const token = String(opts.accessToken || '').trim()
  const wabaId = String(opts.wabaId || '').trim()
  const apiVersion = String(opts.apiVersion || process.env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION)
    .replace(/^\/+|\/+$/g, '')
  if (!token || !wabaId) {
    return { ok: false, error: 'accessToken and wabaId required to subscribe webhooks' }
  }
  const url = `https://graph.facebook.com/${apiVersion}/${wabaId}/subscribed_apps`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    return {
      ok: false,
      error: body?.error?.message || `WABA subscribe failed (${response.status})`,
      meta: body,
    }
  }
  return { ok: true, meta: body }
}

/**
 * Register a phone number for Cloud API after Embedded Signup.
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {string} opts.phoneNumberId
 * @param {string} [opts.pin] 6-digit 2FA pin if required
 * @param {string} [opts.apiVersion]
 */
export async function registerPhoneNumber(opts) {
  const token = String(opts.accessToken || '').trim()
  const phoneNumberId = String(opts.phoneNumberId || '').trim()
  const apiVersion = String(opts.apiVersion || process.env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION)
    .replace(/^\/+|\/+$/g, '')
  if (!token || !phoneNumberId) {
    return { ok: false, error: 'accessToken and phoneNumberId required' }
  }
  const payload = { messaging_product: 'whatsapp' }
  if (opts.pin) payload.pin = String(opts.pin)
  const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/register`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  const body = await response.json().catch(() => ({}))
  // Already registered is often OK for reconnects
  if (!response.ok) {
    const msg = body?.error?.message || ''
    if (/already registered|is registered/i.test(msg)) {
      return { ok: true, alreadyRegistered: true, meta: body }
    }
    return {
      ok: false,
      error: msg || `Phone register failed (${response.status})`,
      meta: body,
    }
  }
  return { ok: true, meta: body }
}
