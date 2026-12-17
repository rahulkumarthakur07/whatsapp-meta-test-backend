/**
 * TikTok Login Kit OAuth v2 helpers (lab).
 * Docs: https://developers.tiktok.com/doc/login-kit-web
 * Token: https://open.tiktokapis.com/v2/oauth/token/
 */

const AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/'
const TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/'
const REVOKE_URL = 'https://open.tiktokapis.com/v2/oauth/revoke/'
const USER_INFO_URL = 'https://open.tiktokapis.com/v2/user/info/'
const VIDEO_LIST_URL = 'https://open.tiktokapis.com/v2/video/list/'
const VIDEO_QUERY_URL = 'https://open.tiktokapis.com/v2/video/query/'

/**
 * @param {object} opts
 * @param {string} opts.clientKey
 * @param {string} opts.redirectUri
 * @param {string} opts.scope
 * @param {string} opts.state
 * @param {number} [opts.disableAutoAuth]
 */
export function buildAuthorizeUrl(opts) {
  const params = new URLSearchParams({
    client_key: String(opts.clientKey || '').trim(),
    response_type: 'code',
    scope: String(opts.scope || 'user.info.basic').trim(),
    redirect_uri: String(opts.redirectUri || '').trim(),
    state: String(opts.state || '').trim(),
  })
  if (opts.disableAutoAuth === 0 || opts.disableAutoAuth === 1) {
    params.set('disable_auto_auth', String(opts.disableAutoAuth))
  }
  return `${AUTH_URL}?${params.toString()}`
}

/**
 * @param {object} opts
 * @param {string} opts.clientKey
 * @param {string} opts.clientSecret
 * @param {string} opts.code
 * @param {string} opts.redirectUri
 */
export async function exchangeCodeForToken(opts) {
  const body = new URLSearchParams({
    client_key: String(opts.clientKey || '').trim(),
    client_secret: String(opts.clientSecret || '').trim(),
    code: String(opts.code || '').trim(),
    grant_type: 'authorization_code',
    redirect_uri: String(opts.redirectUri || '').trim(),
  })
  return postForm(TOKEN_URL, body)
}

/**
 * @param {object} opts
 * @param {string} opts.clientKey
 * @param {string} opts.clientSecret
 * @param {string} opts.refreshToken
 */
export async function refreshAccessToken(opts) {
  const body = new URLSearchParams({
    client_key: String(opts.clientKey || '').trim(),
    client_secret: String(opts.clientSecret || '').trim(),
    grant_type: 'refresh_token',
    refresh_token: String(opts.refreshToken || '').trim(),
  })
  return postForm(TOKEN_URL, body)
}

/**
 * @param {object} opts
 * @param {string} opts.clientKey
 * @param {string} opts.clientSecret
 * @param {string} opts.token
 */
export async function revokeAccessToken(opts) {
  const body = new URLSearchParams({
    client_key: String(opts.clientKey || '').trim(),
    client_secret: String(opts.clientSecret || '').trim(),
    token: String(opts.token || '').trim(),
  })
  return postForm(REVOKE_URL, body)
}

/**
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {string} [opts.fields]
 */
export async function fetchUserInfo(opts) {
  const fields =
    String(opts.fields || '').trim() ||
    'open_id,union_id,avatar_url,avatar_url_100,display_name,bio_description,profile_deep_link,is_verified,username,follower_count,following_count,likes_count,video_count'
  const url = `${USER_INFO_URL}?fields=${encodeURIComponent(fields)}`
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${String(opts.accessToken || '').trim()}`,
    },
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || (json?.error && json.error.code && json.error.code !== 'ok')) {
    return {
      ok: false,
      status: res.status,
      error: json?.error?.message || json?.error?.code || `HTTP ${res.status}`,
      raw: json,
    }
  }
  return { ok: true, user: json?.data?.user || null, raw: json }
}

/**
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {number} [opts.maxCount]
 * @param {string} [opts.cursor]
 */
export async function listVideos(opts) {
  const payload = {
    max_count: Math.min(Math.max(Number(opts.maxCount) || 10, 1), 20),
  }
  if (opts.cursor) payload.cursor = Number(opts.cursor)
  const res = await fetch(`${VIDEO_LIST_URL}?fields=id,title,cover_image_url,create_time,share_url,view_count,like_count,comment_count`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${String(opts.accessToken || '').trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || (json?.error && json.error.code && json.error.code !== 'ok')) {
    return {
      ok: false,
      status: res.status,
      error: json?.error?.message || json?.error?.code || `HTTP ${res.status}`,
      raw: json,
    }
  }
  return {
    ok: true,
    videos: json?.data?.videos || [],
    cursor: json?.data?.cursor,
    hasMore: Boolean(json?.data?.has_more),
    raw: json,
  }
}

/**
 * Query post/publish status by video ids (Content Posting / Display API).
 * @param {object} opts
 * @param {string} opts.accessToken
 * @param {string[]} opts.videoIds
 */
export async function queryVideos(opts) {
  const ids = Array.isArray(opts.videoIds) ? opts.videoIds.map(String).filter(Boolean) : []
  if (!ids.length) return { ok: false, error: 'videoIds required' }
  const res = await fetch(
    `${VIDEO_QUERY_URL}?fields=id,title,cover_image_url,create_time,share_url,view_count,like_count,comment_count`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${String(opts.accessToken || '').trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ filters: { video_ids: ids.slice(0, 20) } }),
    },
  )
  const json = await res.json().catch(() => ({}))
  if (!res.ok || (json?.error && json.error.code && json.error.code !== 'ok')) {
    return {
      ok: false,
      status: res.status,
      error: json?.error?.message || json?.error?.code || `HTTP ${res.status}`,
      raw: json,
    }
  }
  return { ok: true, videos: json?.data?.videos || [], raw: json }
}

/**
 * @param {string} url
 * @param {URLSearchParams} body
 */
async function postForm(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  const json = await res.json().catch(() => ({}))
  // TikTok returns HTTP 200 with error in body for many failures.
  if (!res.ok || json?.error || json?.error_description) {
    const code = json?.error || json?.error_code
    const message = json?.error_description || json?.message || `HTTP ${res.status}`
    if (code && String(code) !== 'ok') {
      return { ok: false, status: res.status, error: String(message), code: String(code), raw: json }
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: String(message), raw: json }
    }
  }
  return {
    ok: true,
    accessToken: json.access_token || null,
    refreshToken: json.refresh_token || null,
    openId: json.open_id || null,
    scope: json.scope || '',
    expiresIn: Number(json.expires_in) || null,
    refreshExpiresIn: Number(json.refresh_expires_in) || null,
    tokenType: json.token_type || 'Bearer',
    raw: json,
  }
}

export const TIKTOK_OAUTH = {
  AUTH_URL,
  TOKEN_URL,
  REVOKE_URL,
  USER_INFO_URL,
  VIDEO_LIST_URL,
  VIDEO_QUERY_URL,
}
