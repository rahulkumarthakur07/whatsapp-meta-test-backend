/**
 * TikTok multi-tenant connections (Login Kit) for the WhatsApp lab DB.
 */

import crypto from 'node:crypto'
import {
  buildAuthorizeUrl,
  exchangeCodeForToken,
  fetchUserInfo,
  listVideos,
  queryVideos,
  refreshAccessToken,
  revokeAccessToken,
} from '../tiktok/oauth.js'
import {
  BUSINESS_MESSAGING_DEFAULT_SCOPES,
  BUSINESS_MESSAGING_DOCS,
  exchangeBusinessAuthCode,
  getBusinessMessagingWebhook,
  listConversations as bizListConversations,
  listMessages as bizListMessages,
  refreshBusinessAccessToken,
  sendSenderAction,
  sendTextMessage,
  subscribeBusinessMessagingWebhook,
} from '../tiktok/businessMessaging.js'

/**
 * @param {object} deps
 * @param {import('@prisma/client').PrismaClient} deps.prisma
 * @param {{ encrypt: Function, decrypt: Function }} deps.crypto
 * @param {{ get: Function, getPublic: Function }} deps.settings
 * @param {() => string} deps.getPublicBaseUrl
 */
export function createTikTokIntegrationService(deps) {
  const { prisma, crypto: tokenCrypto, settings, getPublicBaseUrl } = deps

  /** @type {Map<string, { businessId: string, redirectUri: string, returnOrigin: string, apiKind: string, createdAt: number }>} */
  const oauthStates = new Map()
  const STATE_TTL_MS = 15 * 60 * 1000

  function pruneStates() {
    const now = Date.now()
    for (const [key, value] of oauthStates.entries()) {
      if (now - value.createdAt > STATE_TTL_MS) oauthStates.delete(key)
    }
  }

  /**
   * Where the browser should land after TikTok OAuth (lab UI), not the API host.
   * @param {string} [raw]
   */
  function normalizeReturnOrigin(raw) {
    const value = String(raw || '').trim().replace(/\/$/, '')
    if (!value) return ''
    try {
      const u = new URL(value)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
      // Never send users back to the API host as if it were the UI.
      if (/onrender\.com$/i.test(u.hostname) && /whatsapp-meta-api/i.test(u.hostname)) return ''
      return u.origin
    } catch {
      return ''
    }
  }

  function encryptToken(plaintext) {
    const value = String(plaintext || '')
    if (!value) return { enc: '', iv: '', tag: '' }
    const parts = tokenCrypto.encrypt(value)
    return { enc: parts.ciphertext, iv: parts.iv, tag: parts.tag }
  }

  function decryptToken(enc, iv, tag) {
    if (!enc || !iv || !tag) return ''
    try {
      return tokenCrypto.decrypt({ ciphertext: enc, iv, tag })
    } catch {
      return ''
    }
  }

  function maskToken(token) {
    if (!token) return null
    if (token.length <= 8) return '••••••••'
    return `${token.slice(0, 4)}…${token.slice(-4)}`
  }

  function defaultRedirectUri() {
    const base = String(getPublicBaseUrl() || '').replace(/\/$/, '')
    return `${base}/api/v1/integrations/tiktok/oauth/callback`
  }

  function webhookCallbackUrl() {
    const base = String(getPublicBaseUrl() || '').replace(/\/$/, '')
    return `${base}/api/webhooks/tiktok`
  }

  function businessMessagingWebhookUrl() {
    const base = String(getPublicBaseUrl() || '').replace(/\/$/, '')
    return `${base}/api/webhooks/tiktok-business`
  }

  /**
   * @param {import('@prisma/client').TikTokIntegration} row
   */
  function publicIntegration(row) {
    const access = decryptToken(row.accessTokenEnc, row.accessTokenIv, row.accessTokenTag)
    const refresh = decryptToken(row.refreshTokenEnc, row.refreshTokenIv, row.refreshTokenTag)
    return {
      id: row.id,
      businessId: row.businessId,
      openId: row.openId,
      unionId: row.unionId,
      displayName: row.displayName,
      username: row.username,
      avatarUrl: row.avatarUrl,
      apiKind: row.apiKind || 'LOGIN_KIT',
      scopes: row.scopes,
      status: row.status,
      lastError: row.lastError,
      tokenExpiresAt: row.tokenExpiresAt?.toISOString?.() || null,
      refreshExpiresAt: row.refreshExpiresAt?.toISOString?.() || null,
      hasAccessToken: Boolean(access),
      hasRefreshToken: Boolean(refresh),
      accessTokenMasked: maskToken(access),
      createdAt: row.createdAt?.toISOString?.() || null,
      updatedAt: row.updatedAt?.toISOString?.() || null,
    }
  }

  async function getConfigBundle() {
    const app = await settings.get()
    const publicApp = await settings.getPublic()
    const redirectUri = app.redirectUri || defaultRedirectUri()
    return {
      app,
      publicApp,
      redirectUri,
      webhookCallbackUrl: webhookCallbackUrl(),
      businessMessagingWebhookUrl: businessMessagingWebhookUrl(),
      authorizeBase: 'https://www.tiktok.com/v2/auth/authorize/',
      sandboxMode: app.sandboxMode,
      messagingDocs: BUSINESS_MESSAGING_DOCS,
    }
  }

  /**
   * @param {string} businessId
   * @param {{ returnOrigin?: string }} [opts]
   */
  async function startOAuth(businessId, opts = {}) {
    pruneStates()
    const bundle = await getConfigBundle()
    if (!bundle.app.clientKey || !bundle.app.clientSecret) {
      return {
        ok: false,
        error: 'TikTok client key/secret missing. Save them under TikTok → App settings first.',
      }
    }
    const savedOrigin = normalizeReturnOrigin(bundle.app.frontendOrigin)
    const returnOrigin =
      savedOrigin ||
      normalizeReturnOrigin(opts.returnOrigin) ||
      normalizeReturnOrigin(process.env.LAB_FRONTEND_ORIGIN) ||
      'http://localhost:5173'
    const state = crypto.randomBytes(24).toString('hex')
    oauthStates.set(state, {
      businessId,
      redirectUri: bundle.redirectUri,
      returnOrigin,
      apiKind: 'LOGIN_KIT',
      createdAt: Date.now(),
    })
    const url = buildAuthorizeUrl({
      clientKey: bundle.app.clientKey,
      redirectUri: bundle.redirectUri,
      scope: bundle.app.scopes,
      state,
      disableAutoAuth: 0,
    })
    return {
      ok: true,
      authorizeUrl: url,
      state,
      redirectUri: bundle.redirectUri,
      returnOrigin,
      scopes: bundle.app.scopes,
      apiKind: 'LOGIN_KIT',
    }
  }

  /**
   * Business Messaging authorize (TikTok account holder URL / message scopes).
   * @param {string} businessId
   * @param {{ returnOrigin?: string }} [opts]
   */
  async function startBusinessMessagingOAuth(businessId, opts = {}) {
    pruneStates()
    const bundle = await getConfigBundle()
    if (!bundle.app.clientKey || !bundle.app.clientSecret) {
      return {
        ok: false,
        error: 'TikTok client key/secret missing. Save them under TikTok → App settings first.',
      }
    }
    const returnOrigin =
      normalizeReturnOrigin(bundle.app.frontendOrigin) ||
      normalizeReturnOrigin(opts.returnOrigin) ||
      normalizeReturnOrigin(process.env.LAB_FRONTEND_ORIGIN) ||
      'http://localhost:5173'
    const scopes =
      String(bundle.app.messagingScopes || '').trim() || BUSINESS_MESSAGING_DEFAULT_SCOPES
    const state = crypto.randomBytes(24).toString('hex')
    oauthStates.set(state, {
      businessId,
      redirectUri: bundle.redirectUri,
      returnOrigin,
      apiKind: 'BUSINESS_MESSAGING',
      createdAt: Date.now(),
    })

    let url = ''
    const pasted = String(bundle.app.messagingAuthUrl || '').trim()
    if (pasted) {
      try {
        const u = new URL(pasted)
        u.searchParams.set('state', state)
        if (!u.searchParams.get('redirect_uri')) {
          u.searchParams.set('redirect_uri', bundle.redirectUri)
        }
        if (!u.searchParams.get('client_key')) {
          u.searchParams.set('client_key', bundle.app.clientKey)
        }
        url = u.toString()
      } catch {
        url = ''
      }
    }
    if (!url) {
      url = buildAuthorizeUrl({
        clientKey: bundle.app.clientKey,
        redirectUri: bundle.redirectUri,
        scope: scopes,
        state,
        disableAutoAuth: 1,
      })
    }

    return {
      ok: true,
      authorizeUrl: url,
      state,
      redirectUri: bundle.redirectUri,
      returnOrigin,
      scopes,
      apiKind: 'BUSINESS_MESSAGING',
    }
  }

  /**
   * @param {{ code?: string, state?: string, error?: string, error_description?: string }} query
   */
  async function completeOAuth(query) {
    pruneStates()
    const state = String(query.state || '').trim()
    const pendingEarly = state ? oauthStates.get(state) : null
    if (query.error) {
      if (pendingEarly) oauthStates.delete(state)
      return {
        ok: false,
        error: query.error_description || query.error || 'TikTok authorization denied',
        returnOrigin: pendingEarly?.returnOrigin || '',
      }
    }
    const code = String(query.code || '').trim()
    if (!code || !state) return { ok: false, error: 'code and state are required', returnOrigin: '' }
    const pending = oauthStates.get(state)
    oauthStates.delete(state)
    if (!pending) return { ok: false, error: 'Invalid or expired OAuth state', returnOrigin: '' }

    const app = await settings.get()
    if (!app.clientKey || !app.clientSecret) {
      return {
        ok: false,
        error: 'TikTok client credentials not configured',
        returnOrigin: pending.returnOrigin || '',
      }
    }

    const apiKind =
      pending.apiKind === 'BUSINESS_MESSAGING' ? 'BUSINESS_MESSAGING' : 'LOGIN_KIT'
    const token =
      apiKind === 'BUSINESS_MESSAGING'
        ? await exchangeBusinessAuthCode({
            clientId: app.clientKey,
            clientSecret: app.clientSecret,
            authCode: code,
            redirectUri: pending.redirectUri,
          })
        : await exchangeCodeForToken({
            clientKey: app.clientKey,
            clientSecret: app.clientSecret,
            code,
            redirectUri: pending.redirectUri,
          })
    if (!token.ok || !token.accessToken || !token.openId) {
      return {
        ok: false,
        error: token.error || 'Token exchange failed',
        raw: token.raw,
        returnOrigin: pending.returnOrigin || '',
      }
    }

    let profile = null
    if (apiKind === 'LOGIN_KIT') {
      const info = await fetchUserInfo({ accessToken: token.accessToken })
      if (info.ok) profile = info.user
    }

    const access = encryptToken(token.accessToken)
    const refresh = encryptToken(token.refreshToken || '')
    const expiresAt =
      token.expiresIn != null ? new Date(Date.now() + Number(token.expiresIn) * 1000) : null
    const refreshExpiresAt =
      token.refreshExpiresIn != null
        ? new Date(Date.now() + Number(token.refreshExpiresIn) * 1000)
        : null
    const scopes =
      token.scope ||
      (apiKind === 'BUSINESS_MESSAGING'
        ? app.messagingScopes || BUSINESS_MESSAGING_DEFAULT_SCOPES
        : app.scopes)

    const row = await prisma.tikTokIntegration.upsert({
      where: {
        businessId_openId: {
          businessId: pending.businessId,
          openId: token.openId,
        },
      },
      create: {
        businessId: pending.businessId,
        openId: token.openId,
        apiKind,
        unionId: profile?.union_id || null,
        displayName: profile?.display_name || null,
        username: profile?.username || null,
        avatarUrl: profile?.avatar_url || profile?.avatar_url_100 || null,
        accessTokenEnc: access.enc,
        accessTokenIv: access.iv,
        accessTokenTag: access.tag,
        refreshTokenEnc: refresh.enc,
        refreshTokenIv: refresh.iv,
        refreshTokenTag: refresh.tag,
        scopes,
        tokenExpiresAt: expiresAt,
        refreshExpiresAt,
        status: 'CONNECTED',
        lastError: null,
        profileJson: profile ? JSON.stringify(profile) : null,
      },
      update: {
        apiKind,
        unionId: profile?.union_id || undefined,
        displayName: profile?.display_name || undefined,
        username: profile?.username || undefined,
        avatarUrl: profile?.avatar_url || profile?.avatar_url_100 || undefined,
        accessTokenEnc: access.enc,
        accessTokenIv: access.iv,
        accessTokenTag: access.tag,
        refreshTokenEnc: refresh.enc,
        refreshTokenIv: refresh.iv,
        refreshTokenTag: refresh.tag,
        scopes,
        tokenExpiresAt: expiresAt,
        refreshExpiresAt,
        status: 'CONNECTED',
        lastError: null,
        profileJson: profile ? JSON.stringify(profile) : undefined,
      },
    })

    return {
      ok: true,
      businessId: pending.businessId,
      returnOrigin: pending.returnOrigin || normalizeReturnOrigin(process.env.LAB_FRONTEND_ORIGIN) || '',
      integration: publicIntegration(row),
      profile,
    }
  }

  /**
   * Lab manual connect (paste open_id + access token) for sandbox testing.
   */
  async function connectManual(businessId, body = {}) {
    const openId = String(body.openId || '').trim()
    const accessToken = String(body.accessToken || '').trim()
    if (!openId || !accessToken) {
      return { ok: false, error: 'openId and accessToken are required' }
    }
    const refreshToken = String(body.refreshToken || '').trim()
    const access = encryptToken(accessToken)
    const refresh = encryptToken(refreshToken)

    let profile = null
    const info = await fetchUserInfo({ accessToken })
    if (info.ok) profile = info.user

    const row = await prisma.tikTokIntegration.upsert({
      where: { businessId_openId: { businessId, openId } },
      create: {
        businessId,
        openId,
        unionId: profile?.union_id || String(body.unionId || '').trim() || null,
        displayName: profile?.display_name || String(body.displayName || '').trim() || null,
        username: profile?.username || String(body.username || '').trim() || null,
        avatarUrl: profile?.avatar_url || null,
        accessTokenEnc: access.enc,
        accessTokenIv: access.iv,
        accessTokenTag: access.tag,
        refreshTokenEnc: refresh.enc,
        refreshTokenIv: refresh.iv,
        refreshTokenTag: refresh.tag,
        apiKind:
          String(body.apiKind || '').toUpperCase() === 'BUSINESS_MESSAGING'
            ? 'BUSINESS_MESSAGING'
            : 'LOGIN_KIT',
        scopes: String(body.scopes || '').trim() || (await settings.get()).scopes,
        tokenExpiresAt: body.expiresIn
          ? new Date(Date.now() + Number(body.expiresIn) * 1000)
          : null,
        status: 'CONNECTED',
        lastError: null,
        profileJson: profile ? JSON.stringify(profile) : null,
      },
      update: {
        apiKind:
          String(body.apiKind || '').toUpperCase() === 'BUSINESS_MESSAGING'
            ? 'BUSINESS_MESSAGING'
            : undefined,
        accessTokenEnc: access.enc,
        accessTokenIv: access.iv,
        accessTokenTag: access.tag,
        refreshTokenEnc: refresh.enc || undefined,
        refreshTokenIv: refresh.iv || undefined,
        refreshTokenTag: refresh.tag || undefined,
        displayName: profile?.display_name || undefined,
        username: profile?.username || undefined,
        avatarUrl: profile?.avatar_url || undefined,
        status: 'CONNECTED',
        lastError: null,
        profileJson: profile ? JSON.stringify(profile) : undefined,
      },
    })
    return { ok: true, integration: publicIntegration(row), profile }
  }

  async function listForBusiness(businessId) {
    const rows = await prisma.tikTokIntegration.findMany({
      where: { businessId },
      orderBy: { updatedAt: 'desc' },
    })
    return rows.map(publicIntegration)
  }

  async function getById(id) {
    return prisma.tikTokIntegration.findUnique({ where: { id } })
  }

  async function getAccessToken(row) {
    let access = decryptToken(row.accessTokenEnc, row.accessTokenIv, row.accessTokenTag)
    const refresh = decryptToken(row.refreshTokenEnc, row.refreshTokenIv, row.refreshTokenTag)
    const expiresAt = row.tokenExpiresAt ? new Date(row.tokenExpiresAt).getTime() : 0
    const needsRefresh = expiresAt && expiresAt < Date.now() + 60_000
    if (needsRefresh && refresh) {
      const app = await settings.get()
      const isBiz = row.apiKind === 'BUSINESS_MESSAGING'
      const refreshed = isBiz
        ? await refreshBusinessAccessToken({
            clientId: app.clientKey,
            clientSecret: app.clientSecret,
            refreshToken: refresh,
          })
        : await refreshAccessToken({
            clientKey: app.clientKey,
            clientSecret: app.clientSecret,
            refreshToken: refresh,
          })
      if (refreshed.ok && refreshed.accessToken) {
        const encA = encryptToken(refreshed.accessToken)
        const encR = encryptToken(refreshed.refreshToken || refresh)
        await prisma.tikTokIntegration.update({
          where: { id: row.id },
          data: {
            accessTokenEnc: encA.enc,
            accessTokenIv: encA.iv,
            accessTokenTag: encA.tag,
            refreshTokenEnc: encR.enc,
            refreshTokenIv: encR.iv,
            refreshTokenTag: encR.tag,
            tokenExpiresAt: refreshed.expiresIn
              ? new Date(Date.now() + refreshed.expiresIn * 1000)
              : null,
            refreshExpiresAt: refreshed.refreshExpiresIn
              ? new Date(Date.now() + refreshed.refreshExpiresIn * 1000)
              : undefined,
            status: 'CONNECTED',
            lastError: null,
          },
        })
        access = refreshed.accessToken
      } else {
        await prisma.tikTokIntegration.update({
          where: { id: row.id },
          data: {
            status: 'NEEDS_REAUTH',
            lastError: refreshed.error || 'Refresh failed',
          },
        })
      }
    }
    return access
  }

  async function refreshConnection(integrationId) {
    const row = await getById(integrationId)
    if (!row) return { ok: false, error: 'Integration not found' }
    await getAccessToken(row)
    const next = await getById(integrationId)
    return { ok: true, integration: publicIntegration(next) }
  }

  async function disconnect(integrationId, { revoke = true } = {}) {
    const row = await getById(integrationId)
    if (!row) return { ok: false, error: 'Integration not found' }
    const access = decryptToken(row.accessTokenEnc, row.accessTokenIv, row.accessTokenTag)
    if (revoke && access) {
      const app = await settings.get()
      try {
        await revokeAccessToken({
          clientKey: app.clientKey,
          clientSecret: app.clientSecret,
          token: access,
        })
      } catch {
        // still mark disconnected locally
      }
    }
    await prisma.tikTokIntegration.update({
      where: { id: integrationId },
      data: {
        status: 'DISCONNECTED',
        accessTokenEnc: '',
        accessTokenIv: '',
        accessTokenTag: '',
        refreshTokenEnc: '',
        refreshTokenIv: '',
        refreshTokenTag: '',
        lastError: null,
      },
    })
    return { ok: true }
  }

  async function fetchProfile(integrationId) {
    const row = await getById(integrationId)
    if (!row) return { ok: false, error: 'Integration not found' }
    const access = await getAccessToken(row)
    if (!access) return { ok: false, error: 'No access token — reconnect TikTok' }
    const info = await fetchUserInfo({ accessToken: access })
    if (!info.ok) {
      await prisma.tikTokIntegration.update({
        where: { id: integrationId },
        data: { lastError: info.error || 'user.info failed', status: 'ERROR' },
      })
      return { ok: false, error: info.error, raw: info.raw }
    }
    const updated = await prisma.tikTokIntegration.update({
      where: { id: integrationId },
      data: {
        displayName: info.user?.display_name || row.displayName,
        username: info.user?.username || row.username,
        avatarUrl: info.user?.avatar_url || row.avatarUrl,
        unionId: info.user?.union_id || row.unionId,
        profileJson: JSON.stringify(info.user || {}),
        status: 'CONNECTED',
        lastError: null,
      },
    })
    return { ok: true, profile: info.user, integration: publicIntegration(updated) }
  }

  async function fetchVideos(integrationId, { maxCount, cursor } = {}) {
    const row = await getById(integrationId)
    if (!row) return { ok: false, error: 'Integration not found' }
    const access = await getAccessToken(row)
    if (!access) return { ok: false, error: 'No access token — reconnect TikTok' }
    return listVideos({ accessToken: access, maxCount, cursor })
  }

  async function fetchVideoQuery(integrationId, videoIds) {
    const row = await getById(integrationId)
    if (!row) return { ok: false, error: 'Integration not found' }
    const access = await getAccessToken(row)
    if (!access) return { ok: false, error: 'No access token — reconnect TikTok' }
    return queryVideos({ accessToken: access, videoIds })
  }

  /**
   * Ingest TikTok webhook JSON. Ack is handled by the route; this persists + reacts.
   * @param {object} body
   */
  async function ingestWebhook(body) {
    const eventType = String(body?.event || 'unknown')
    const clientKey = String(body?.client_key || '')
    const userOpenId = String(body?.user_openid || '')
    const createTime = Number(body?.create_time) || Math.floor(Date.now() / 1000)
    let content = body?.content
    if (typeof content === 'string') {
      try {
        content = JSON.parse(content)
      } catch {
        content = { raw: content }
      }
    }

    const dedupeKey = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          eventType,
          userOpenId,
          createTime,
          content,
        }),
      )
      .digest('hex')

    const existing = await prisma.tikTokWebhookEvent.findUnique({ where: { dedupeKey } })
    if (existing) {
      return { ok: true, duplicate: true, eventId: existing.id }
    }

    let integration = null
    if (userOpenId) {
      integration = await prisma.tikTokIntegration.findFirst({
        where: { openId: userOpenId },
        orderBy: { updatedAt: 'desc' },
      })
    }

    const event = await prisma.tikTokWebhookEvent.create({
      data: {
        dedupeKey,
        integrationId: integration?.id || null,
        eventType,
        clientKey: clientKey || null,
        userOpenId: userOpenId || null,
        rawPayload: JSON.stringify({ ...body, content }),
        processingStatus: 'PROCESSING',
      },
    })

    try {
      if (eventType === 'authorization.removed' && integration) {
        const reason =
          content && typeof content === 'object' ? Number(content.reason) : null
        await prisma.tikTokIntegration.update({
          where: { id: integration.id },
          data: {
            status: 'DISCONNECTED',
            accessTokenEnc: '',
            accessTokenIv: '',
            accessTokenTag: '',
            refreshTokenEnc: '',
            refreshTokenIv: '',
            refreshTokenTag: '',
            lastError: `authorization.removed reason=${reason ?? 'unknown'}`,
          },
        })
      }

      await prisma.tikTokWebhookEvent.update({
        where: { id: event.id },
        data: { processingStatus: 'DONE', processedAt: new Date() },
      })
      return { ok: true, eventId: event.id, eventType, integrationId: integration?.id || null }
    } catch (err) {
      await prisma.tikTokWebhookEvent.update({
        where: { id: event.id },
        data: {
          processingStatus: 'FAILED',
          errorInfo: err instanceof Error ? err.message : String(err),
          processedAt: new Date(),
        },
      })
      throw err
    }
  }

  async function listWebhookEvents({ limit = 50, businessId = null } = {}) {
    const take = Math.min(Math.max(Number(limit) || 50, 1), 200)
    /** @type {import('@prisma/client').Prisma.TikTokWebhookEventWhereInput} */
    const where = {}
    if (businessId) {
      where.integration = { businessId }
    }
    const rows = await prisma.tikTokWebhookEvent.findMany({
      where,
      orderBy: { receivedAt: 'desc' },
      take,
      include: { integration: { select: { id: true, businessId: true, openId: true, displayName: true } } },
    })
    return rows.map((r) => ({
      id: r.id,
      eventType: r.eventType,
      clientKey: r.clientKey,
      userOpenId: r.userOpenId,
      processingStatus: r.processingStatus,
      errorInfo: r.errorInfo,
      receivedAt: r.receivedAt.toISOString(),
      processedAt: r.processedAt?.toISOString?.() || null,
      integration: r.integration,
      payload: safeJson(r.rawPayload),
    }))
  }

  function safeJson(raw) {
    try {
      return JSON.parse(raw)
    } catch {
      return { raw }
    }
  }

  async function subscribeMessagingWebhook() {
    const app = await settings.get()
    if (!app.clientKey || !app.clientSecret) {
      return { ok: false, error: 'TikTok client key/secret missing' }
    }
    return subscribeBusinessMessagingWebhook({
      appId: app.clientKey,
      secret: app.clientSecret,
      eventType: 'DIRECT_MESSAGE',
      callbackUrl: businessMessagingWebhookUrl(),
    })
  }

  async function getMessagingWebhookConfig() {
    const app = await settings.get()
    if (!app.clientKey || !app.clientSecret) {
      return { ok: false, error: 'TikTok client key/secret missing' }
    }
    return getBusinessMessagingWebhook({
      appId: app.clientKey,
      secret: app.clientSecret,
      eventType: 'DIRECT_MESSAGE',
    })
  }

  async function listMessagingConversations(integrationId, opts = {}) {
    const row = await getById(integrationId)
    if (!row) return { ok: false, error: 'Integration not found' }
    if (row.apiKind !== 'BUSINESS_MESSAGING') {
      return {
        ok: false,
        error: 'This connection is Login Kit only. Connect with Business Messaging first.',
      }
    }
    const access = await getAccessToken(row)
    if (!access) return { ok: false, error: 'No access token — reconnect Business Messaging' }
    const result = await bizListConversations({
      accessToken: access,
      businessId: row.openId,
      conversationType: opts.conversationType || 'SINGLE',
      limit: opts.limit,
      cursor: opts.cursor,
    })
    if (!result.ok) return result
    return {
      ok: true,
      conversations: result.data?.conversations || [],
      hasMore: Boolean(result.data?.has_more),
      cursor: result.data?.cursor,
      raw: result.raw,
    }
  }

  async function listMessagingMessages(integrationId, conversationId) {
    const row = await getById(integrationId)
    if (!row) return { ok: false, error: 'Integration not found' }
    if (row.apiKind !== 'BUSINESS_MESSAGING') {
      return { ok: false, error: 'Business Messaging connection required' }
    }
    const access = await getAccessToken(row)
    if (!access) return { ok: false, error: 'No access token — reconnect Business Messaging' }
    const result = await bizListMessages({
      accessToken: access,
      businessId: row.openId,
      conversationId,
    })
    if (!result.ok) return result
    return {
      ok: true,
      messages: result.data?.messages || [],
      participants: result.data?.participants || [],
      raw: result.raw,
    }
  }

  async function sendMessagingText(integrationId, conversationId, text) {
    const row = await getById(integrationId)
    if (!row) return { ok: false, error: 'Integration not found' }
    if (row.apiKind !== 'BUSINESS_MESSAGING') {
      return { ok: false, error: 'Business Messaging connection required' }
    }
    const access = await getAccessToken(row)
    if (!access) return { ok: false, error: 'No access token — reconnect Business Messaging' }
    await sendSenderAction({
      accessToken: access,
      businessId: row.openId,
      conversationId,
      action: 'TYPING',
    }).catch(() => null)
    const result = await sendTextMessage({
      accessToken: access,
      businessId: row.openId,
      conversationId,
      text,
    })
    if (!result.ok) return result
    return {
      ok: true,
      messageId: result.data?.message?.message_id || null,
      raw: result.raw,
    }
  }

  return {
    getConfigBundle,
    startOAuth,
    startBusinessMessagingOAuth,
    completeOAuth,
    connectManual,
    listForBusiness,
    getById,
    publicIntegration,
    refreshConnection,
    disconnect,
    fetchProfile,
    fetchVideos,
    fetchVideoQuery,
    ingestWebhook,
    listWebhookEvents,
    defaultRedirectUri,
    webhookCallbackUrl,
    businessMessagingWebhookUrl,
    subscribeMessagingWebhook,
    getMessagingWebhookConfig,
    listMessagingConversations,
    listMessagingMessages,
    sendMessagingText,
  }
}
