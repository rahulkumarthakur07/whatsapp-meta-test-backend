/**
 * /api/v1 TikTok Login Kit + webhook lab routes.
 * Separate from WhatsApp; same lab auth + tenant gates.
 */

import { Router } from 'express'
import { requireAuth, requireRole, assertBusinessAccess } from '../auth/middleware.js'

/**
 * @param {object} deps
 * @param {import('@prisma/client').PrismaClient} deps.prisma
 * @param {ReturnType<import('../services/tiktokIntegrationService.js').createTikTokIntegrationService>} deps.tiktok
 * @param {ReturnType<import('../services/tiktokSettingsService.js').createTikTokSettingsService>} deps.tiktokSettings
 */
export function createV1TikTokRouter(deps) {
  const { prisma, tiktok, tiktokSettings } = deps
  const router = Router()

  function deny(res, gate) {
    return res.status(gate.status || 403).json({ ok: false, error: gate.error })
  }

  // OAuth callback is registered on the app (public) before WhatsApp requireAuth.
  // This router is auth-gated only.
  router.use(requireAuth)

  router.get('/integrations/tiktok/config', async (req, res) => {
    const bundle = await tiktok.getConfigBundle()
    res.json({
      ok: true,
      configured: Boolean(bundle.app.clientKey && bundle.app.clientSecret),
      settings: bundle.publicApp,
      redirectUri: bundle.redirectUri,
      webhookCallbackUrl: bundle.webhookCallbackUrl,
      businessMessagingWebhookUrl: bundle.businessMessagingWebhookUrl,
      authorizeBase: bundle.authorizeBase,
      docs: {
        overview: 'https://developers.tiktok.com/doc/overview/',
        createApp: 'https://developers.tiktok.com/doc/getting-started-create-an-app/',
        loginKit: 'https://developers.tiktok.com/doc/login-kit-web',
        webhooks: 'https://developers.tiktok.com/doc/webhooks-overview',
        webhookEvents: 'https://developers.tiktok.com/doc/webhooks-events',
        sandbox: 'https://developers.tiktok.com/doc/sandbox/',
        ...(bundle.messagingDocs || {}),
      },
      actor: { role: req.labUser.role, businessId: req.labUser.businessId },
    })
  })

  router.get('/integrations/tiktok/settings', requireRole('SUPERADMIN'), async (_req, res) => {
    const bundle = await tiktok.getConfigBundle()
    res.json({
      ok: true,
      settings: bundle.publicApp,
      redirectUri: bundle.redirectUri,
      webhookCallbackUrl: bundle.webhookCallbackUrl,
    })
  })

  router.patch('/integrations/tiktok/settings', requireRole('SUPERADMIN'), async (req, res) => {
    const settings = await tiktokSettings.update(req.body || {})
    const bundle = await tiktok.getConfigBundle()
    res.json({
      ok: true,
      settings,
      redirectUri: bundle.redirectUri,
      webhookCallbackUrl: bundle.webhookCallbackUrl,
    })
  })

  router.get('/integrations/tiktok/status', async (req, res) => {
    const businessId = String(req.query.businessId || req.labUser.businessId || '')
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const integrations = await tiktok.listForBusiness(businessId)
    res.json({
      ok: true,
      businessId,
      connectedCount: integrations.filter((i) => i.status === 'CONNECTED').length,
      integrations,
    })
  })

  // Static paths before /:integrationId
  router.get('/integrations/tiktok/events', async (req, res) => {
    const businessId = String(req.query.businessId || '')
    if (businessId) {
      const gate = assertBusinessAccess(req, businessId)
      if (!gate.ok) return deny(res, gate)
    } else if (req.labUser.role !== 'SUPERADMIN') {
      const gate = assertBusinessAccess(req, req.labUser.businessId)
      if (!gate.ok) return deny(res, gate)
    }
    const scopeBusinessId =
      req.labUser.role === 'SUPERADMIN' ? businessId || null : req.labUser.businessId
    const events = await tiktok.listWebhookEvents({
      limit: req.query.limit,
      businessId: scopeBusinessId,
    })
    res.json({ ok: true, events })
  })

  /** Lab-only: inject a webhook payload without TikTok (local testing). */
  router.post('/integrations/tiktok/events/simulate', requireRole('SUPERADMIN'), async (req, res) => {
    const body = req.body || {}
    const payload = {
      client_key: body.client_key || (await tiktokSettings.get()).clientKey || 'lab_sim',
      event: body.event || 'authorization.removed',
      create_time: body.create_time || Math.floor(Date.now() / 1000),
      user_openid: body.user_openid || body.openId || '',
      content:
        typeof body.content === 'string'
          ? body.content
          : JSON.stringify(body.content || { reason: 1 }),
    }
    const result = await tiktok.ingestWebhook(payload)
    res.json({ ok: true, result, payload })
  })

  router.post('/integrations/tiktok/oauth/start', async (req, res) => {
    const businessId = String(req.body?.businessId || req.labUser.businessId || '')
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const biz = await prisma.labBusiness.findUnique({ where: { id: businessId } })
    if (!biz) return res.status(404).json({ ok: false, error: 'Business not found' })
    const returnOrigin =
      String(req.body?.returnOrigin || '').trim() ||
      String(req.get('X-Lab-Public-Origin') || '').trim() ||
      String(req.get('Origin') || '').trim()
    const kind = String(req.body?.apiKind || 'LOGIN_KIT').toUpperCase()
    const result =
      kind === 'BUSINESS_MESSAGING'
        ? await tiktok.startBusinessMessagingOAuth(businessId, { returnOrigin })
        : await tiktok.startOAuth(businessId, { returnOrigin })
    if (!result.ok) return res.status(400).json(result)
    res.json(result)
  })

  router.post('/integrations/tiktok/messaging/webhook/subscribe', requireRole('SUPERADMIN'), async (_req, res) => {
    const result = await tiktok.subscribeMessagingWebhook()
    if (!result.ok) return res.status(400).json(result)
    res.json({
      ok: true,
      data: result.data,
      callbackUrl: tiktok.businessMessagingWebhookUrl(),
    })
  })

  router.get('/integrations/tiktok/messaging/webhook', requireRole('SUPERADMIN'), async (_req, res) => {
    const result = await tiktok.getMessagingWebhookConfig()
    if (!result.ok) return res.status(400).json(result)
    res.json({
      ok: true,
      data: result.data,
      callbackUrl: tiktok.businessMessagingWebhookUrl(),
    })
  })

  router.post('/integrations/tiktok/connect-manual', async (req, res) => {
    const businessId = String(req.body?.businessId || req.labUser.businessId || '')
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const result = await tiktok.connectManual(businessId, req.body || {})
    if (!result.ok) return res.status(400).json(result)
    res.json(result)
  })

  router.post('/integrations/tiktok/:integrationId/refresh', async (req, res) => {
    const row = await tiktok.getById(req.params.integrationId)
    if (!row) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, row.businessId)
    if (!gate.ok) return deny(res, gate)
    const result = await tiktok.refreshConnection(row.id)
    if (!result.ok) return res.status(400).json(result)
    res.json(result)
  })

  router.post('/integrations/tiktok/:integrationId/disconnect', async (req, res) => {
    const row = await tiktok.getById(req.params.integrationId)
    if (!row) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, row.businessId)
    if (!gate.ok) return deny(res, gate)
    const revoke = req.body?.revoke !== false
    const result = await tiktok.disconnect(row.id, { revoke })
    res.json(result)
  })

  router.get('/integrations/tiktok/:integrationId/profile', async (req, res) => {
    const row = await tiktok.getById(req.params.integrationId)
    if (!row) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, row.businessId)
    if (!gate.ok) return deny(res, gate)
    const result = await tiktok.fetchProfile(row.id)
    if (!result.ok) return res.status(400).json(result)
    res.json(result)
  })

  router.get('/integrations/tiktok/:integrationId/videos', async (req, res) => {
    const row = await tiktok.getById(req.params.integrationId)
    if (!row) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, row.businessId)
    if (!gate.ok) return deny(res, gate)
    const result = await tiktok.fetchVideos(row.id, {
      maxCount: req.query.maxCount,
      cursor: req.query.cursor,
    })
    if (!result.ok) return res.status(400).json(result)
    res.json(result)
  })

  router.post('/integrations/tiktok/:integrationId/videos/query', async (req, res) => {
    const row = await tiktok.getById(req.params.integrationId)
    if (!row) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, row.businessId)
    if (!gate.ok) return deny(res, gate)
    const ids = Array.isArray(req.body?.videoIds)
      ? req.body.videoIds
      : String(req.body?.videoIds || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
    const result = await tiktok.fetchVideoQuery(row.id, ids)
    if (!result.ok) return res.status(400).json(result)
    res.json(result)
  })

  router.get('/integrations/tiktok/:integrationId/messaging/conversations', async (req, res) => {
    const row = await tiktok.getById(req.params.integrationId)
    if (!row) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, row.businessId)
    if (!gate.ok) return deny(res, gate)
    const result = await tiktok.listMessagingConversations(row.id, {
      conversationType: req.query.conversationType || 'SINGLE',
      limit: req.query.limit,
      cursor: req.query.cursor,
    })
    if (!result.ok) return res.status(400).json(result)
    res.json(result)
  })

  router.get(
    '/integrations/tiktok/:integrationId/messaging/conversations/:conversationId/messages',
    async (req, res) => {
      const row = await tiktok.getById(req.params.integrationId)
      if (!row) return res.status(404).json({ ok: false, error: 'Not found' })
      const gate = assertBusinessAccess(req, row.businessId)
      if (!gate.ok) return deny(res, gate)
      const result = await tiktok.listMessagingMessages(
        row.id,
        decodeURIComponent(req.params.conversationId),
      )
      if (!result.ok) return res.status(400).json(result)
      res.json(result)
    },
  )

  router.post(
    '/integrations/tiktok/:integrationId/messaging/conversations/:conversationId/send',
    async (req, res) => {
      const row = await tiktok.getById(req.params.integrationId)
      if (!row) return res.status(404).json({ ok: false, error: 'Not found' })
      const gate = assertBusinessAccess(req, row.businessId)
      if (!gate.ok) return deny(res, gate)
      const text = String(req.body?.text || '').trim()
      if (!text) return res.status(400).json({ ok: false, error: 'text required' })
      const result = await tiktok.sendMessagingText(
        row.id,
        decodeURIComponent(req.params.conversationId),
        text,
      )
      if (!result.ok) return res.status(400).json(result)
      res.json(result)
    },
  )

  return router
}
