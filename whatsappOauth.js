/**
 * WhatsApp Embedded Signup helpers (Facebook Login for Business).
 * Browser runs FB.login(config_id); server exchanges code for a business token.
 */

const DEFAULT_API_VERSION = 'v21.0'

/**
 * Exchange Embedded Signup code for a business token.
 * Official Tech Provider docs: ONLY client_id + client_secret + code.
 * Do NOT send redirect_uri for FB.login Embedded Signup — wrong redirect_uri
 * returns error 36008 and can burn the one-time code.
 *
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

  // Official Tech Provider docs: GET with only these three fields (no redirect_uri).
  // Prefer POST form body so long codes are not mangled in the query string.
  const form = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    code,
  })
  // Single attempt only — OAuth codes are one-time. Do not retry with redirect_uri variants.
  const url = `https://graph.facebook.com/${apiVersion}/oauth/access_token`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
  })
  const body = await response.json().catch(() => ({}))

  if (!response.ok || !body?.access_token) {
    const msg = body?.error?.message || `Token exchange failed (${response.status})`
    const subcode = body?.error?.error_subcode
    console.warn('[oauth] token exchange failed', {
      apiVersion,
      appIdTail: appId.slice(-4),
      codeLen: code.length,
      status: response.status,
      subcode,
      fbtrace_id: body?.error?.fbtrace_id,
      message: msg,
    })
    return {
      ok: false,
      error: msg,
      meta: body,
      hint: /redirect_uri/i.test(msg)
        ? [
            'This Meta error usually means: (1) wrong App Secret for this App ID,',
            '(2) config_id is not a WhatsApp Embedded Signup configuration (create from template),',
            '(3) Allowed Domains / Valid OAuth Redirect URIs missing https://yetiwize.com/,',
            'or (4) the code was already used / expired. Fix Meta settings, re-save App Secret in Playground, then Connect once more.',
          ].join(' ')
        : 'Exchange failed. Codes expire in ~5 minutes and are single-use — click Connect WhatsApp again after fixing Meta settings.',
    }
  }
  return {
    ok: true,
    accessToken: String(body.access_token).trim(),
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
 * When WA_EMBEDDED_SIGNUP postMessage is missing phone/waba ids,
 * discover them with the exchanged business token.
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {string} [opts.preferredWabaId]
 * @param {string} [opts.preferredPhoneNumberId]
 * @param {string} [opts.apiVersion]
 */
export async function discoverWhatsAppAssets(opts) {
  const token = String(opts.accessToken || '').trim()
  const apiVersion = String(opts.apiVersion || process.env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION)
    .replace(/^\/+|\/+$/g, '')
  if (!token) return { ok: false, error: 'accessToken required' }

  const preferredWabaId = String(opts.preferredWabaId || '').trim()
  const preferredPhoneNumberId = String(opts.preferredPhoneNumberId || '').trim()

  /** @type {Array<{ wabaId: string, phoneNumberId: string, displayPhoneNumber?: string|null, verifiedName?: string|null }>} */
  const found = []

  async function phonesForWaba(wabaId) {
    const url = `https://graph.facebook.com/${apiVersion}/${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name`
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) return []
    const list = Array.isArray(body?.data) ? body.data : []
    return list.map((row) => ({
      wabaId,
      phoneNumberId: String(row.id || ''),
      displayPhoneNumber: row.display_phone_number || null,
      verifiedName: row.verified_name || null,
    })).filter((row) => row.phoneNumberId)
  }

  if (preferredWabaId) {
    found.push(...(await phonesForWaba(preferredWabaId)))
  }

  if (!found.length) {
    // Client token from Embedded Signup can list shared / owned WABAs.
    const wabaUrl = `https://graph.facebook.com/${apiVersion}/me/whatsapp_business_accounts?fields=id,name`
    const wabaRes = await fetch(wabaUrl, { headers: { Authorization: `Bearer ${token}` } })
    const wabaBody = await wabaRes.json().catch(() => ({}))
    const wabas = Array.isArray(wabaBody?.data) ? wabaBody.data : []
    for (const waba of wabas) {
      const id = String(waba.id || '').trim()
      if (!id) continue
      found.push(...(await phonesForWaba(id)))
    }
  }

  if (!found.length) {
    return {
      ok: false,
      error:
        'Could not find a WhatsApp phone number for this login. Complete Embedded Signup with a phone selected, or wait for WA_EMBEDDED_SIGNUP session info.',
    }
  }

  let chosen = found[0]
  if (preferredPhoneNumberId) {
    chosen = found.find((row) => row.phoneNumberId === preferredPhoneNumberId) || chosen
  }
  if (preferredWabaId) {
    const sameWaba = found.filter((row) => row.wabaId === preferredWabaId)
    if (sameWaba.length) {
      chosen =
        (preferredPhoneNumberId
          ? sameWaba.find((row) => row.phoneNumberId === preferredPhoneNumberId)
          : null) || sameWaba[0]
    }
  }

  return {
    ok: true,
    wabaId: chosen.wabaId,
    phoneNumberId: chosen.phoneNumberId,
    displayPhoneNumber: chosen.displayPhoneNumber || null,
    verifiedName: chosen.verifiedName || null,
    candidates: found.length,
  }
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
