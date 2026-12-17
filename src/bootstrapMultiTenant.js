/**
 * Wires Prisma multi-tenant WhatsApp stack onto the existing Express lab app.
 */

import http from 'node:http'
import path from 'node:path'
import { getPrisma } from './db/prisma.js'
import { createTokenEncryption } from './crypto/tokenEncryption.js'
import { createWhatsAppIntegrationService } from './services/whatsappIntegrationService.js'
import { createWhatsAppMessagingService } from './services/whatsappMessagingService.js'
import { createWebhookProcessor } from './workers/webhookProcessor.js'
import { createV1WhatsAppRouter } from './routes/v1WhatsappRoutes.js'
import { createV1AuthRouter } from './routes/v1AuthRoutes.js'
import { createV1TikTokRouter } from './routes/v1TiktokRoutes.js'
import { createAuthService } from './auth/authService.js'
import { createSocketHub } from './realtime/socketHub.js'
import {
  enqueueJob,
  initJobQueue,
  registerJobHandler,
  getQueueMode,
} from './queue/jobQueue.js'
import { verifyMetaSignature, shouldSkipSignatureVerify } from './webhook/signature.js'
import {
  verifyTikTokSignature,
  shouldSkipTikTokSignatureVerify,
} from './tiktok/signature.js'
import { createTikTokSettingsService } from './services/tiktokSettingsService.js'
import { createTikTokIntegrationService } from './services/tiktokIntegrationService.js'

/**
 * @param {import('express').Express} app
 * @param {object} opts
 * @param {string} opts.dataDir
 * @param {string} opts.apiVersion
 * @param {string} opts.verifyToken
 * @param {() => { metaAppId: string, metaAppSecret: string }} opts.getMetaApp
 * @param {() => string} [opts.getPublicBaseUrl]
 * @param {() => string} [opts.getFrontendOrigin]
 * @param {number} opts.port
 */
export async function bootstrapMultiTenant(app, opts) {
  const prisma = getPrisma()
  await prisma.$connect()

  const crypto = createTokenEncryption(opts.dataDir)
  /** @type {{ publish: (e: object) => void } | null} */
  let socketHub = null

  const onRealtime = (event) => {
    socketHub?.publish(event)
  }

  const getPublicBaseUrl =
    typeof opts.getPublicBaseUrl === 'function' ? opts.getPublicBaseUrl : () => ''
  const getFrontendOrigin =
    typeof opts.getFrontendOrigin === 'function' ? opts.getFrontendOrigin : () => ''

  const tiktokSettings = createTikTokSettingsService({ prisma, crypto })
  await tiktokSettings.ensureRow()
  const tiktok = createTikTokIntegrationService({
    prisma,
    crypto,
    settings: tiktokSettings,
    getPublicBaseUrl,
  })

  const integrations = createWhatsAppIntegrationService({
    prisma,
    crypto,
    apiVersion: opts.apiVersion,
    getMetaApp: opts.getMetaApp,
  })

  const messaging = createWhatsAppMessagingService({
    prisma,
    integrations,
    enqueueJob,
    apiVersion: opts.apiVersion,
    onRealtime,
  })

  const webhookProcessor = createWebhookProcessor({
    prisma,
    integrations,
    enqueueJob,
    onRealtime,
  })

  registerJobHandler('webhook', (payload) => webhookProcessor.processWebhookJob(payload))
  registerJobHandler('inbound', (payload) => webhookProcessor.processInboundJob(payload))
  registerJobHandler('status', (payload) => webhookProcessor.processStatusJob(payload))
  registerJobHandler('outbound', (payload) => messaging.processOutboundJob(payload))
  registerJobHandler('automation', async (payload) => {
    // Load per-business prompt/mode for future AI auto-reply workers.
    if (!payload?.businessId) return
    try {
      const biz = await prisma.labBusiness.findUnique({
        where: { id: payload.businessId },
        select: {
          id: true,
          autoReplyEnabled: true,
          responseMode: true,
          systemPrompt: true,
          name: true,
        },
      })
      if (process.env.WA_AUTOMATION_DEBUG === '1') {
        console.log('[automation]', {
          businessId: payload.businessId,
          conversationId: payload.conversationId,
          autoReplyEnabled: biz?.autoReplyEnabled,
          responseMode: biz?.responseMode,
          promptChars: (biz?.systemPrompt || '').length,
          text: String(payload.text || '').slice(0, 80),
        })
      }
    } catch (err) {
      console.warn('[automation] lookup failed', err instanceof Error ? err.message : err)
    }
  })
  registerJobHandler('media', async () => {
    // Placeholder for media download jobs
  })

  await initJobQueue()

  const auth = createAuthService(prisma)
  const seeded = await auth.ensureSuperadminFromEnv()
  if (seeded.created) {
    console.log('[auth] SUPERADMIN ready from LAB_SUPERADMIN_EMAIL')
  }

  const v1Auth = createV1AuthRouter({ auth })
  const v1 = createV1WhatsAppRouter({
    prisma,
    integrations,
    messaging,
    getMetaApp: opts.getMetaApp,
    verifyToken: opts.verifyToken,
  })
  const v1TikTok = createV1TikTokRouter({
    prisma,
    tiktok,
    tiktokSettings,
  })

  function frontendRedirect(pathAndQuery, preferredOrigin = '') {
    const origin = String(preferredOrigin || getFrontendOrigin() || '')
      .trim()
      .replace(/\/$/, '')
    if (origin) return `${origin}${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`
    return pathAndQuery
  }

  // Public health + TikTok OAuth callback must be registered before WhatsApp requireAuth.
  app.get('/api/v1/health', (_req, res) => {
    res.json({
      ok: true,
      mode: 'multi-tenant-whatsapp',
      queue: getQueueMode(),
      database: 'prisma-postgres',
      timestamp: new Date().toISOString(),
    })
  })
  app.get('/api/v1/integrations/tiktok/oauth/callback', async (req, res) => {
    try {
      const result = await tiktok.completeOAuth({
        code: req.query.code,
        state: req.query.state,
        error: req.query.error,
        error_description: req.query.error_description,
      })
      if (!result.ok) {
        const q = new URLSearchParams({
          tiktok: 'error',
          message: result.error || 'OAuth failed',
        })
        return res.redirect(frontendRedirect(`/?${q.toString()}`, result.returnOrigin))
      }
      const q = new URLSearchParams({
        tiktok: 'connected',
        businessId: result.businessId || '',
        openId: result.integration?.openId || '',
      })
      return res.redirect(frontendRedirect(`/?${q.toString()}`, result.returnOrigin))
    } catch (err) {
      const q = new URLSearchParams({
        tiktok: 'error',
        message: err instanceof Error ? err.message : 'OAuth callback failed',
      })
      return res.redirect(frontendRedirect(`/?${q.toString()}`))
    }
  })
  // TikTok "Test event" often POSTs here by mistake when OAuth redirect is pasted as webhook URL.
  // Keep this public so operators get a clear message instead of requireAuth 401.
  app.post('/api/v1/integrations/tiktok/oauth/callback', (_req, res) => {
    const base = String(getPublicBaseUrl() || '').replace(/\/$/, '')
    const loginKit = `${base}/api/webhooks/tiktok`
    const business = `${base}/api/webhooks/tiktok-business`
    return res.status(405).json({
      ok: false,
      error:
        'This URL is the OAuth redirect (browser GET only). For TikTok webhook Test event, use the Login Kit or Business Messaging webhook URL.',
      useInstead: {
        loginKitWebhook: loginKit,
        businessMessagingWebhook: business,
      },
    })
  })

  // Auth routes first (login/register public); WhatsApp routes require Bearer token.
  app.use('/api/v1', v1Auth)
  app.use('/api/v1', v1)
  // TikTok authenticated routes (callback already registered above as public).
  app.use('/api/v1', v1TikTok)

  /**
   * Shared webhook handler (central Meta app — all tenants).
   */
  async function handleWebhookPost(req, res) {
    const meta = opts.getMetaApp()
    const skip = shouldSkipSignatureVerify()
    if (!skip) {
      const verified = verifyMetaSignature(req.rawBody || Buffer.from(''), req.get('X-Hub-Signature-256'), meta.metaAppSecret)
      if (!verified.ok) {
        console.warn('[webhook] signature rejected', verified.error)
        return res.sendStatus(401)
      }
    } else if (!meta.metaAppSecret) {
      console.warn('[webhook] WHATSAPP_WEBHOOK_SKIP_SIGNATURE=1 — signature not verified')
    }

    // Ack immediately after signature check.
    res.sendStatus(200)

    try {
      const result = await webhookProcessor.ingestWebhookPayload(req.body || {})
      if (process.env.WA_WEBHOOK_DEBUG === '1') {
        console.log('[webhook] ingested', result)
      }
    } catch (err) {
      console.error('[webhook] ingest failed', err instanceof Error ? err.message : err)
    }
  }

  function handleWebhookGet(req, res) {
    const mode = String(req.query['hub.mode'] || '')
    const token = String(req.query['hub.verify_token'] || '')
    const challenge = String(req.query['hub.challenge'] || '')
    if (mode === 'subscribe' && token && token === opts.verifyToken) {
      return res.status(200).send(challenge)
    }
    return res.sendStatus(403)
  }

  // Canonical paths from the product brief
  app.get('/api/webhooks/whatsapp', handleWebhookGet)
  app.post('/api/webhooks/whatsapp', handleWebhookPost)
  // Keep legacy lab paths
  app.get('/webhooks/whatsapp', handleWebhookGet)
  app.post('/webhooks/whatsapp', handleWebhookPost)

  /**
   * TikTok webhooks (central app callback URL in Developer Portal).
   * Docs: https://developers.tiktok.com/doc/webhooks-overview
   */
  async function handleTikTokWebhookPost(req, res) {
    const appCfg = await tiktokSettings.get()
    const skip = shouldSkipTikTokSignatureVerify()
    // Lab/sandbox: portal "Test URL" may omit TikTok-Signature, or secret may not be saved yet.
    // Still ack HTTP 200 so TikTok can enable/save the callback. Real signature mismatches still 401.
    const sandboxSoft = appCfg.sandboxMode !== false
    if (!skip) {
      const verified = verifyTikTokSignature(
        req.rawBody || Buffer.from(''),
        req.get('TikTok-Signature'),
        appCfg.clientSecret,
      )
      if (!verified.ok) {
        const softOk =
          sandboxSoft &&
          (verified.error === 'TikTok client secret not configured' ||
            verified.error === 'Missing TikTok-Signature header')
        if (!softOk) {
          console.warn('[tiktok-webhook] signature rejected', verified.error)
          return res.sendStatus(401)
        }
        console.warn('[tiktok-webhook] sandbox soft-accept:', verified.error)
      }
    } else if (!appCfg.clientSecret) {
      console.warn('[tiktok-webhook] TIKTOK_WEBHOOK_SKIP_SIGNATURE=1 — signature not verified')
    }

    // Ack immediately after signature check (TikTok requires HTTP 200).
    res.sendStatus(200)

    try {
      const result = await tiktok.ingestWebhook(req.body || {})
      if (process.env.TIKTOK_WEBHOOK_DEBUG === '1') {
        console.log('[tiktok-webhook] ingested', result)
      }
      socketHub?.publish({
        type: 'tiktok_webhook',
        at: new Date().toISOString(),
        result,
      })
    } catch (err) {
      console.error(
        '[tiktok-webhook] ingest failed',
        err instanceof Error ? err.message : err,
      )
    }
  }

  app.post('/api/webhooks/tiktok', handleTikTokWebhookPost)
  app.post('/webhooks/tiktok', handleTikTokWebhookPost)
  // Business Messaging DIRECT_MESSAGE callback (same ingest, dedicated URL for portal config)
  app.post('/api/webhooks/tiktok-business', handleTikTokWebhookPost)
  app.post('/webhooks/tiktok-business', handleTikTokWebhookPost)
  // Health/ping for operators pasting the callback URL
  app.get('/api/webhooks/tiktok', (_req, res) => {
    res.json({
      ok: true,
      channel: 'tiktok',
      note: 'Register this HTTPS URL as the Callback URL in TikTok Developer Portal. TikTok sends POST events only.',
    })
  })
  app.get('/webhooks/tiktok', (_req, res) => {
    res.json({ ok: true, channel: 'tiktok', alias: true })
  })
  app.get('/api/webhooks/tiktok-business', (_req, res) => {
    res.json({
      ok: true,
      channel: 'tiktok-business-messaging',
      note: 'Use with /business/webhook/update/ event_type=DIRECT_MESSAGE. Docs: Business Messaging webhooks v1.3.',
    })
  })

  const server = http.createServer(app)
  socketHub = createSocketHub(server)

  await new Promise((resolve) => {
    server.listen(opts.port, () => resolve(undefined))
  })

  console.log(`[multi-tenant] Prisma + Socket.IO + queue(${getQueueMode()}) ready`)
  console.log(`[multi-tenant] Webhooks: /api/webhooks/whatsapp and /webhooks/whatsapp`)
  console.log(`[multi-tenant] TikTok webhooks: /api/webhooks/tiktok and /webhooks/tiktok`)
  console.log(`[multi-tenant] API: /api/v1/integrations/whatsapp`)
  console.log(`[multi-tenant] TikTok API: /api/v1/integrations/tiktok`)

  return {
    server,
    prisma,
    integrations,
    messaging,
    tiktok,
    tiktokSettings,
    socketHub,
    enqueueJob,
  }
}
