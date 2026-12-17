/**
 * TikTok Business Messaging API (v1.3) helpers for the lab.
 * Docs: https://business-api.tiktok.com/portal/docs/business-messaging-api-get-started/v1.3
 */

const API_BASE = 'https://business-api.tiktok.com/open_api/v1.3'

export const BUSINESS_MESSAGING_DEFAULT_SCOPES = [
  'user.info.basic',
  'user.info.profile',
  'user.info.stats',
  'user.account.type',
  'message.list.read',
  'message.list.send',
  'message.list.manage',
].join(',')

/**
 * @param {object} body
 * @param {string} [accessToken]
 */
async function postJson(path, body, accessToken) {
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' }
  if (accessToken) headers['Access-Token'] = accessToken
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  return normalizeBizResponse(res.status, json)
}

/**
 * @param {string} path
 * @param {Record<string, string | number | undefined>} query
 * @param {string} accessToken
 */
async function getJson(path, query, accessToken) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(query || {})) {
    if (v === undefined || v === null || v === '') continue
    qs.set(k, String(v))
  }
  const url = `${API_BASE}${path}?${qs.toString()}`
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'Access-Token': accessToken },
  })
  const json = await res.json().catch(() => ({}))
  return normalizeBizResponse(res.status, json)
}

function normalizeBizResponse(httpStatus, json) {
  const code = Number(json?.code)
  if (httpStatus >= 400 || (Number.isFinite(code) && code !== 0)) {
    return {
      ok: false,
      status: httpStatus,
      code,
      error: json?.message || `HTTP ${httpStatus}`,
      requestId: json?.request_id || null,
      raw: json,
    }
  }
  return {
    ok: true,
    status: httpStatus,
    code: 0,
    data: json?.data || {},
    requestId: json?.request_id || null,
    raw: json,
  }
}

/**
 * Exchange TikTok account holder auth_code for Business Messaging tokens.
 * @param {object} opts
 */
export async function exchangeBusinessAuthCode(opts) {
  const result = await postJson('/tt_user/oauth2/token/', {
    client_id: String(opts.clientId || opts.clientKey || '').trim(),
    client_secret: String(opts.clientSecret || '').trim(),
    grant_type: 'authorization_code',
    auth_code: String(opts.authCode || opts.code || '').trim(),
    redirect_uri: String(opts.redirectUri || '').trim(),
  })
  if (!result.ok) return result
  const d = result.data || {}
  return {
    ok: true,
    accessToken: d.access_token || null,
    refreshToken: d.refresh_token || null,
    openId: d.open_id || null,
    scope: d.scope || '',
    expiresIn: Number(d.expires_in) || null,
    refreshExpiresIn: Number(d.refresh_token_expires_in) || null,
    tokenType: d.token_type || 'Bearer',
    raw: result.raw,
  }
}

/**
 * @param {object} opts
 */
export async function refreshBusinessAccessToken(opts) {
  const result = await postJson('/tt_user/oauth2/refresh_token/', {
    client_id: String(opts.clientId || opts.clientKey || '').trim(),
    client_secret: String(opts.clientSecret || '').trim(),
    grant_type: 'refresh_token',
    refresh_token: String(opts.refreshToken || '').trim(),
  })
  if (!result.ok) return result
  const d = result.data || {}
  return {
    ok: true,
    accessToken: d.access_token || null,
    refreshToken: d.refresh_token || null,
    openId: d.open_id || null,
    scope: d.scope || '',
    expiresIn: Number(d.expires_in) || null,
    refreshExpiresIn: Number(d.refresh_token_expires_in) || null,
    raw: result.raw,
  }
}

/**
 * App-level DIRECT_MESSAGE webhook subscription.
 * @param {object} opts
 */
export async function subscribeBusinessMessagingWebhook(opts) {
  return postJson('/business/webhook/update/', {
    app_id: String(opts.appId || opts.clientKey || '').trim(),
    secret: String(opts.secret || opts.clientSecret || '').trim(),
    event_type: String(opts.eventType || 'DIRECT_MESSAGE').trim(),
    callback_url: String(opts.callbackUrl || '').trim(),
  })
}

/**
 * @param {object} opts
 */
export async function getBusinessMessagingWebhook(opts) {
  return postJson('/business/webhook/get/', {
    app_id: String(opts.appId || opts.clientKey || '').trim(),
    secret: String(opts.secret || opts.clientSecret || '').trim(),
    event_type: String(opts.eventType || 'DIRECT_MESSAGE').trim(),
  })
}

/**
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {string} opts.businessId open_id
 * @param {'SINGLE'|'STRANGER'} [opts.conversationType]
 * @param {number} [opts.limit]
 * @param {number} [opts.cursor]
 */
export async function listConversations(opts) {
  return getJson(
    '/business/message/conversation/list/',
    {
      business_id: opts.businessId,
      conversation_type: opts.conversationType || 'SINGLE',
      limit: opts.limit ?? 50,
      cursor: opts.cursor ?? 0,
    },
    opts.accessToken,
  )
}

/**
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {string} opts.businessId
 * @param {string} opts.conversationId
 * @param {number} [opts.limit]
 * @param {number} [opts.cursor]
 */
export async function listMessages(opts) {
  return getJson(
    '/business/message/content/list/',
    {
      business_id: opts.businessId,
      conversation_id: opts.conversationId,
      limit: opts.limit ?? 20,
      cursor: opts.cursor ?? 0,
    },
    opts.accessToken,
  )
}

/**
 * Send a TEXT message to a conversation.
 * @param {object} opts
 */
export async function sendTextMessage(opts) {
  return postJson(
    '/business/message/send/',
    {
      business_id: String(opts.businessId || '').trim(),
      recipient_type: 'CONVERSATION',
      recipient: String(opts.conversationId || '').trim(),
      message_type: 'TEXT',
      text: { body: String(opts.text || '') },
    },
    opts.accessToken,
  )
}

/**
 * Optional typing / mark-read sender action.
 * @param {object} opts
 * @param {'TYPING'|'MARK_READ'} opts.action
 */
export async function sendSenderAction(opts) {
  return postJson(
    '/business/message/send/',
    {
      business_id: String(opts.businessId || '').trim(),
      recipient_type: 'CONVERSATION',
      recipient: String(opts.conversationId || '').trim(),
      message_type: 'SENDER_ACTION',
      sender_action: opts.action,
    },
    opts.accessToken,
  )
}

export const BUSINESS_MESSAGING_DOCS = {
  getStarted:
    'https://business-api.tiktok.com/portal/docs/business-messaging-api-get-started/v1.3',
  authentication:
    'https://business-api.tiktok.com/portal/docs/business-messaging-api-authentication/v1.3',
  authorization: 'https://business-api.tiktok.com/portal/docs/authorization/v1.3',
  bmWebhooks:
    'https://business-api.tiktok.com/portal/docs/subscribe-to-business-messaging-webhook-events-via-webhooks-api/v1.3',
  sendMessage:
    'https://business-api.tiktok.com/portal/docs/send-a-message-to-a-conversation/v1.3',
  conversations:
    'https://business-api.tiktok.com/portal/docs/get-a-list-of-conversations/v1.3',
}
