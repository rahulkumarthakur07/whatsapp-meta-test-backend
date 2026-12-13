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
import { createAuthService } from './auth/authService.js'
import { createSocketHub } from './realtime/socketHub.js'
import {
  enqueueJob,
  initJobQueue,
  registerJobHandler,
  getQueueMode,
} from './queue/jobQueue.js'
import { verifyMetaSignature, shouldSkipSignatureVerify } from './webhook/signature.js'

/**
 * @param {import('express').Express} app
 * @param {object} opts
 * @param {string} opts.dataDir
 * @param {string} opts.apiVersion
 * @param {string} opts.verifyToken
 * @param {() => { metaAppId: string, metaAppSecret: string }} opts.getMetaApp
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
  // Public health must be registered before the auth-gated WhatsApp router.
  app.get('/api/v1/health', (_req, res) => {
    res.json({
      ok: true,
      mode: 'multi-tenant-whatsapp',
      queue: getQueueMode(),
      database: 'prisma-postgres',
      timestamp: new Date().toISOString(),
    })
  })
  // Auth routes first (login/register public); WhatsApp routes require Bearer token.
  app.use('/api/v1', v1Auth)
  app.use('/api/v1', v1)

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

  const server = http.createServer(app)
  socketHub = createSocketHub(server)

  await new Promise((resolve) => {
    server.listen(opts.port, () => resolve(undefined))
  })

  console.log(`[multi-tenant] Prisma + Socket.IO + queue(${getQueueMode()}) ready`)
  console.log(`[multi-tenant] Webhooks: /api/webhooks/whatsapp and /webhooks/whatsapp`)
  console.log(`[multi-tenant] API: /api/v1/integrations/whatsapp`)

  return {
    server,
    prisma,
    integrations,
    messaging,
    socketHub,
    enqueueJob,
  }
}
