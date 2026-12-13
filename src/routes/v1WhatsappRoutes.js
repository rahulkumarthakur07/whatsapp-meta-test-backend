/**
 * /api/v1 WhatsApp multi-tenant routes (lab) — requires login.
 */

import { Router } from 'express'
import { requireAuth, requireRole, assertBusinessAccess } from '../auth/middleware.js'

/**
 * @param {object} deps
 */
export function createV1WhatsAppRouter(deps) {
  const {
    prisma,
    integrations,
    messaging,
    getMetaApp,
    verifyToken,
  } = deps

  const router = Router()
  router.use(requireAuth)

  function deny(res, gate) {
    return res.status(gate.status || 403).json({ ok: false, error: gate.error })
  }

  // --- Lab tenants (Business + Branch) ---
  router.get('/lab/businesses', async (req, res) => {
    const where =
      req.labUser.role === 'SUPERADMIN'
        ? {}
        : { id: req.labUser.businessId || '__none__' }
    const businesses = await prisma.labBusiness.findMany({
      where,
      include: { branches: true, integrations: { include: { phoneNumbers: true } } },
      orderBy: { createdAt: 'desc' },
    })
    res.json({
      ok: true,
      businesses: businesses.map((b) => ({
        id: b.id,
        name: b.name,
        slug: b.slug,
        systemPrompt: b.systemPrompt,
        responseMode: b.responseMode,
        autoReplyEnabled: b.autoReplyEnabled,
        branches: b.branches,
        integrations: b.integrations.map((i) => integrations.publicIntegration(i, i.phoneNumbers)),
      })),
      actor: { role: req.labUser.role, businessId: req.labUser.businessId },
    })
  })

  router.get('/lab/businesses/:businessId/settings', async (req, res) => {
    const businessId = req.params.businessId
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const business = await prisma.labBusiness.findUnique({
      where: { id: businessId },
      include: {
        branches: true,
        integrations: { include: { phoneNumbers: true } },
      },
    })
    if (!business) return res.status(404).json({ ok: false, error: 'Business not found' })
    res.json({
      ok: true,
      settings: {
        id: business.id,
        name: business.name,
        slug: business.slug,
        systemPrompt: business.systemPrompt || '',
        responseMode: business.responseMode || 'text',
        autoReplyEnabled: business.autoReplyEnabled !== false,
        branches: business.branches,
        integrations: business.integrations.map((i) =>
          integrations.publicIntegration(i, i.phoneNumbers),
        ),
      },
    })
  })

  router.patch('/lab/businesses/:businessId/settings', async (req, res) => {
    const businessId = req.params.businessId
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const body = req.body || {}
    const data = {}
    if (typeof body.systemPrompt === 'string') data.systemPrompt = body.systemPrompt
    if (typeof body.responseMode === 'string') {
      const mode = String(body.responseMode).toLowerCase()
      data.responseMode = mode === 'voice' || mode === 'both' ? mode : 'text'
    }
    if (typeof body.autoReplyEnabled === 'boolean') data.autoReplyEnabled = body.autoReplyEnabled
    if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim()
    const business = await prisma.labBusiness.update({
      where: { id: businessId },
      data,
    })
    res.json({
      ok: true,
      settings: {
        id: business.id,
        name: business.name,
        slug: business.slug,
        systemPrompt: business.systemPrompt || '',
        responseMode: business.responseMode || 'text',
        autoReplyEnabled: business.autoReplyEnabled !== false,
      },
    })
  })

  /** Superadmin-only create (owners use /auth/register-business). */
  router.post('/lab/businesses', requireRole('SUPERADMIN'), async (req, res) => {
    const name = String(req.body?.name || '').trim()
    if (!name) return res.status(400).json({ ok: false, error: 'name required' })
    let slug = String(req.body?.slug || name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48)
    if (!slug) slug = `biz-${Date.now()}`
    const exists = await prisma.labBusiness.findUnique({ where: { slug } })
    if (exists) slug = `${slug}-${Date.now().toString(36)}`
    const business = await prisma.labBusiness.create({
      data: {
        name,
        slug,
        branches: {
          create: {
            name: String(req.body?.mainBranchName || 'Main').trim() || 'Main',
            city: req.body?.city || null,
            isMain: true,
          },
        },
      },
      include: { branches: true },
    })
    res.status(201).json({ ok: true, business })
  })

  router.post('/lab/businesses/:businessId/branches', async (req, res) => {
    const businessId = req.params.businessId
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const name = String(req.body?.name || '').trim()
    if (!name) return res.status(400).json({ ok: false, error: 'name required' })
    const business = await prisma.labBusiness.findUnique({ where: { id: businessId } })
    if (!business) return res.status(404).json({ ok: false, error: 'Business not found' })
    const branch = await prisma.labBranch.create({
      data: {
        businessId,
        name,
        city: req.body?.city || null,
        isMain: Boolean(req.body?.isMain),
      },
    })
    res.status(201).json({ ok: true, branch })
  })

  // --- Integrations ---
  /** Safe Meta Embedded Signup config for the Connect WhatsApp button (no app secret). */
  router.get('/integrations/whatsapp/embedded-signup-config', async (req, res) => {
    res.json({ ok: true, ...integrations.getEmbeddedSignupPublicConfig() })
  })

  router.get('/integrations/whatsapp', async (req, res) => {
    const businessId = String(req.query.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const list = await integrations.listIntegrations(businessId)
    res.json({ ok: true, integrations: list })
  })

  router.get('/integrations/whatsapp/status', async (req, res) => {
    const businessId = String(req.query.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const list = await integrations.listIntegrations(businessId)
    const connected = list.filter((i) => i.status === 'CONNECTED')
    res.json({
      ok: true,
      connectedCount: connected.length,
      phoneCount: connected.reduce((n, i) => n + (i.phoneNumbers?.length || 0), 0),
      integrations: list,
      metaAppConfigured: Boolean(getMetaApp().metaAppId && getMetaApp().metaAppSecret),
      verifyToken,
    })
  })

  router.post('/integrations/whatsapp/connect', async (req, res) => {
    const body = req.body || {}
    const businessId = String(body.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)

    if (body.accessToken && body.phoneNumberId && !body.code) {
      const result = await integrations.connectManual({
        businessId,
        accessToken: body.accessToken,
        phoneNumberId: body.phoneNumberId,
        wabaId: body.wabaId,
        branchId: body.branchId || null,
      })
      if (!result.ok) return res.status(result.status || 400).json(result)
      return res.json(result)
    }

    const result = await integrations.connectWithOAuth({
      businessId,
      code: body.code,
      wabaId: body.wabaId,
      phoneNumberId: body.phoneNumberId,
      branchId: body.branchId || null,
      pin: body.pin,
      redirectUri: body.redirectUri || body.redirect_uri || '',
    })
    if (!result.ok) return res.status(result.status || 400).json(result)
    return res.json(result)
  })

  router.delete('/integrations/whatsapp/:integrationId', async (req, res) => {
    const businessId = String(req.query.businessId || req.body?.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const result = await integrations.disconnectIntegration(req.params.integrationId, businessId)
    if (!result.ok) return res.status(result.status || 400).json(result)
    res.json(result)
  })

  router.post('/integrations/whatsapp/phone-numbers/:id/disconnect', async (req, res) => {
    const businessId = String(req.body?.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const result = await integrations.disconnectPhone(req.params.id, businessId)
    if (!result.ok) return res.status(result.status || 400).json(result)
    res.json(result)
  })

  router.get('/integrations/whatsapp/phone-numbers', async (req, res) => {
    const businessId = String(req.query.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const phones = await prisma.whatsAppPhoneNumber.findMany({
      where: { integration: { businessId } },
      include: { branch: true, integration: true },
      orderBy: { createdAt: 'desc' },
    })
    res.json({
      ok: true,
      phoneNumbers: phones.map((p) => ({
        ...integrations.publicPhone(p),
        branch: p.branch,
        wabaId: p.integration.wabaId,
        integrationStatus: p.integration.status,
      })),
    })
  })

  router.post('/integrations/whatsapp/phone-numbers/:id/assign-branch', async (req, res) => {
    const businessId = String(req.body?.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const branchId =
      req.body?.branchId === null || req.body?.branchId === ''
        ? null
        : String(req.body?.branchId || '').trim()
    const result = await integrations.assignPhoneToBranch(req.params.id, businessId, branchId)
    if (!result.ok) return res.status(result.status || 400).json(result)
    res.json(result)
  })

  // --- Conversations / inbox ---
  router.get('/whatsapp/conversations', async (req, res) => {
    const businessId = String(req.query.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const where = { businessId }
    if (req.query.branchId) where.branchId = String(req.query.branchId)
    if (req.query.status) where.status = String(req.query.status)
    if (req.query.assignedStaffId === 'unassigned') where.assignedStaffId = null
    else if (req.query.assignedStaffId) where.assignedStaffId = String(req.query.assignedStaffId)
    if (req.query.unread === '1') where.unreadCount = { gt: 0 }
    const q = String(req.query.q || '').trim()
    if (q) {
      where.OR = [
        { contact: { displayName: { contains: q, mode: 'insensitive' } } },
        { contact: { waId: { contains: q.replace(/\D/g, '') } } },
      ]
    }
    const conversations = await prisma.whatsAppConversation.findMany({
      where,
      include: {
        contact: true,
        phoneNumber: true,
        branch: true,
        assignedStaff: true,
      },
      orderBy: [{ lastMessageAt: 'desc' }, { updatedAt: 'desc' }],
      take: Math.min(Number(req.query.limit) || 50, 100),
    })
    res.json({ ok: true, conversations })
  })

  router.get('/whatsapp/conversations/:id', async (req, res) => {
    const conversation = await prisma.whatsAppConversation.findFirst({
      where: { id: req.params.id },
      include: {
        contact: true,
        phoneNumber: true,
        branch: true,
        assignedStaff: true,
      },
    })
    if (!conversation) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, conversation.businessId)
    if (!gate.ok) return deny(res, gate)
    res.json({ ok: true, conversation })
  })

  router.get('/whatsapp/conversations/:id/messages', async (req, res) => {
    const conversation = await prisma.whatsAppConversation.findFirst({
      where: { id: req.params.id },
    })
    if (!conversation) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, conversation.businessId)
    if (!gate.ok) return deny(res, gate)
    const messages = await prisma.whatsAppMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: { timestamp: 'asc' },
      take: Math.min(Number(req.query.limit) || 200, 500),
    })
    if (req.query.markRead === '1') {
      await prisma.whatsAppConversation.update({
        where: { id: conversation.id },
        data: { unreadCount: 0 },
      })
    }
    res.json({ ok: true, messages })
  })

  router.post('/whatsapp/conversations/:id/messages', async (req, res) => {
    const conversation = await prisma.whatsAppConversation.findFirst({
      where: { id: req.params.id },
    })
    if (!conversation) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, conversation.businessId)
    if (!gate.ok) return deny(res, gate)
    const result = await messaging.sendToConversation({
      conversationId: req.params.id,
      businessId: conversation.businessId,
      staffId: req.labUser.staffId || req.body?.staffId,
      text: req.body?.text,
      messageType: req.body?.messageType,
      isInternalNote: Boolean(req.body?.isInternalNote),
      templateName: req.body?.templateName,
      templateLanguage: req.body?.templateLanguage,
    })
    if (!result.ok) return res.status(result.status || 400).json(result)
    res.json(result)
  })

  router.patch('/whatsapp/conversations/:id/assign', async (req, res) => {
    const conversation = await prisma.whatsAppConversation.findFirst({
      where: { id: req.params.id },
    })
    if (!conversation) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, conversation.businessId)
    if (!gate.ok) return deny(res, gate)
    const assignedUserId = req.body?.assignedUserId ? String(req.body.assignedUserId) : null
    if (assignedUserId) {
      const staff = await prisma.labStaff.findFirst({
        where: { id: assignedUserId, businessId: conversation.businessId },
      })
      if (!staff) return res.status(400).json({ ok: false, error: 'Staff not found' })
    }
    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.whatsAppConversation.update({
        where: { id: conversation.id },
        data: {
          assignedStaffId: assignedUserId,
          status: assignedUserId ? 'ASSIGNED' : 'OPEN',
        },
      })
      if (assignedUserId) {
        await tx.whatsAppAssignment.create({
          data: {
            conversationId: conversation.id,
            assignedUserId,
            assignedByUserId: req.labUser.staffId || null,
          },
        })
      }
      return next
    })
    res.json({ ok: true, conversation: updated })
  })

  router.patch('/whatsapp/conversations/:id/status', async (req, res) => {
    const conversation = await prisma.whatsAppConversation.findFirst({
      where: { id: req.params.id },
    })
    if (!conversation) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, conversation.businessId)
    if (!gate.ok) return deny(res, gate)
    const status = String(req.body?.status || '').toUpperCase()
    if (!['OPEN', 'ASSIGNED', 'PENDING', 'CLOSED'].includes(status)) {
      return res.status(400).json({ ok: false, error: 'Invalid status' })
    }
    const updated = await prisma.whatsAppConversation.update({
      where: { id: conversation.id },
      data: {
        status,
        ...(req.body?.markUnread ? { unreadCount: { increment: 1 } } : {}),
      },
    })
    res.json({ ok: true, conversation: updated })
  })

  // --- Automations ---
  router.get('/whatsapp/automations', async (req, res) => {
    const businessId = String(req.query.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const automations = await prisma.whatsAppAutomation.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
    })
    res.json({ ok: true, automations })
  })

  router.post('/whatsapp/automations', async (req, res) => {
    const businessId = String(req.body?.businessId || req.labUser.businessId || '').trim()
    const gate = assertBusinessAccess(req, businessId)
    if (!gate.ok) return deny(res, gate)
    const automation = await prisma.whatsAppAutomation.create({
      data: {
        businessId,
        branchId: req.body?.branchId || null,
        name: String(req.body?.name || 'Automation').trim(),
        trigger: String(req.body?.trigger || 'inbound_text'),
        action: String(req.body?.action || 'ai_reply'),
        configJson: JSON.stringify(req.body?.config || {}),
        enabled: req.body?.enabled !== false,
      },
    })
    res.status(201).json({ ok: true, automation })
  })

  router.patch('/whatsapp/automations/:id', async (req, res) => {
    const existing = await prisma.whatsAppAutomation.findFirst({
      where: { id: req.params.id },
    })
    if (!existing) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, existing.businessId)
    if (!gate.ok) return deny(res, gate)
    const automation = await prisma.whatsAppAutomation.update({
      where: { id: existing.id },
      data: {
        name: req.body?.name !== undefined ? String(req.body.name) : undefined,
        trigger: req.body?.trigger !== undefined ? String(req.body.trigger) : undefined,
        action: req.body?.action !== undefined ? String(req.body.action) : undefined,
        configJson:
          req.body?.config !== undefined ? JSON.stringify(req.body.config) : undefined,
        enabled: req.body?.enabled !== undefined ? Boolean(req.body.enabled) : undefined,
        branchId: req.body?.branchId !== undefined ? req.body.branchId || null : undefined,
      },
    })
    res.json({ ok: true, automation })
  })

  router.delete('/whatsapp/automations/:id', async (req, res) => {
    const existing = await prisma.whatsAppAutomation.findFirst({
      where: { id: req.params.id },
    })
    if (!existing) return res.status(404).json({ ok: false, error: 'Not found' })
    const gate = assertBusinessAccess(req, existing.businessId)
    if (!gate.ok) return deny(res, gate)
    await prisma.whatsAppAutomation.delete({ where: { id: existing.id } })
    res.json({ ok: true })
  })

  return router
}
