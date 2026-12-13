/**
 * Persist Meta webhook events and process inbound messages / statuses asynchronously.
 */

import crypto from 'node:crypto'

/**
 * @param {object} deps
 * @param {import('@prisma/client').PrismaClient} deps.prisma
 * @param {ReturnType<import('../services/whatsappIntegrationService.js').createWhatsAppIntegrationService>} deps.integrations
 * @param {(type: string, payload: object, opts?: object) => Promise<object>} deps.enqueueJob
 * @param {(event: object) => void} [deps.onRealtime]
 */
export function createWebhookProcessor(deps) {
  const { prisma, integrations, enqueueJob, onRealtime } = deps

  function dedupeKeyForChange(value) {
    if (value?.id) return `msg_${value.id}`
    if (value?.statuses?.[0]?.id) return `status_${value.statuses[0].id}_${value.statuses[0].status}`
    const hash = crypto.createHash('sha256').update(JSON.stringify(value || {})).digest('hex').slice(0, 32)
    return `raw_${hash}`
  }

  /**
   * Fast path after HTTP 200: store events + enqueue.
   * @param {object} body
   */
  async function ingestWebhookPayload(body) {
    if (body?.object !== 'whatsapp_business_account') {
      return { ok: true, skipped: true, reason: 'not_whatsapp_business_account' }
    }
    const entries = Array.isArray(body.entry) ? body.entry : []
    let enqueued = 0
    for (const entry of entries) {
      const wabaId = String(entry?.id || '')
      const changes = Array.isArray(entry?.changes) ? entry.changes : []
      for (const change of changes) {
        const value = change?.value || {}
        const field = String(change?.field || 'unknown')
        const metaPhone =
          value?.metadata?.phone_number_id ||
          value?.phone_number_id ||
          null
        const resolved = metaPhone
          ? await integrations.resolveByMetaPhoneNumberId(metaPhone)
          : null
        const integrationId = resolved?.integrationId || null
        const key = dedupeKeyForChange({
          ...value,
          id: value?.messages?.[0]?.id || value?.statuses?.[0]?.id,
          statuses: value?.statuses,
          field,
          wabaId,
        })

        try {
          await prisma.whatsAppWebhookEvent.create({
            data: {
              dedupeKey: key,
              integrationId,
              eventType: field,
              rawPayload: JSON.stringify({ entryId: entry?.id, field, value }),
              processingStatus: 'RECEIVED',
            },
          })
        } catch (err) {
          // Unique constraint → duplicate
          if (String(err?.code) === 'P2002') continue
          throw err
        }

        await enqueueJob(
          'webhook',
          {
            dedupeKey: key,
            wabaId,
            field,
            value,
            metaPhoneNumberId: metaPhone,
            integrationId,
            phoneRowId: resolved?.id || null,
            businessId: resolved?.integration?.businessId || null,
            branchId: resolved?.branchId || null,
          },
          { jobId: key, attempts: 5 },
        )
        enqueued += 1
      }
    }
    return { ok: true, enqueued }
  }

  async function processWebhookJob(payload) {
    const event = await prisma.whatsAppWebhookEvent.findUnique({
      where: { dedupeKey: payload.dedupeKey },
    })
    if (!event) return
    if (event.processingStatus === 'DONE') return

    await prisma.whatsAppWebhookEvent.update({
      where: { id: event.id },
      data: { processingStatus: 'PROCESSING' },
    })

    try {
      const value = payload.value || {}
      if (Array.isArray(value.messages) && value.messages.length) {
        await enqueueJob('inbound', payload, {
          jobId: `inbound_${payload.dedupeKey}`,
        })
      }
      if (Array.isArray(value.statuses) && value.statuses.length) {
        await enqueueJob('status', payload, {
          jobId: `status_${payload.dedupeKey}`,
        })
      }
      await prisma.whatsAppWebhookEvent.update({
        where: { id: event.id },
        data: { processingStatus: 'DONE', processedAt: new Date() },
      })
    } catch (err) {
      await prisma.whatsAppWebhookEvent.update({
        where: { id: event.id },
        data: {
          processingStatus: 'FAILED',
          errorInfo: err instanceof Error ? err.message : String(err),
        },
      })
      throw err
    }
  }

  async function processInboundJob(payload) {
    const value = payload.value || {}
    const metaPhoneNumberId = payload.metaPhoneNumberId
    if (!metaPhoneNumberId) return

    const phoneRow = await integrations.resolveByMetaPhoneNumberId(metaPhoneNumberId)
    if (!phoneRow) {
      console.warn('[inbound] unknown phone_number_id', metaPhoneNumberId)
      return
    }
    const businessId = phoneRow.integration.businessId
    const branchId = phoneRow.branchId
    const contacts = Array.isArray(value.contacts) ? value.contacts : []
    const messages = Array.isArray(value.messages) ? value.messages : []

    for (const msg of messages) {
      const waId = String(msg.from || contacts[0]?.wa_id || '').replace(/\D/g, '')
      if (!waId) continue
      const metaMessageId = String(msg.id || '')
      if (metaMessageId) {
        const existing = await prisma.whatsAppMessage.findUnique({
          where: { metaMessageId },
        })
        if (existing) continue
      }

      const contactProfile = contacts.find((c) => String(c.wa_id).replace(/\D/g, '') === waId)
      const contact = await prisma.whatsAppContact.upsert({
        where: { businessId_waId: { businessId, waId } },
        create: {
          businessId,
          waId,
          displayName: contactProfile?.profile?.name || null,
          profileJson: contactProfile ? JSON.stringify(contactProfile) : null,
        },
        update: {
          displayName: contactProfile?.profile?.name || undefined,
        },
      })

      const conversation = await prisma.whatsAppConversation.upsert({
        where: {
          phoneNumberId_contactId: {
            phoneNumberId: phoneRow.id,
            contactId: contact.id,
          },
        },
        create: {
          businessId,
          branchId,
          phoneNumberId: phoneRow.id,
          contactId: contact.id,
          status: 'OPEN',
          unreadCount: 1,
          lastMessageAt: new Date(Number(msg.timestamp || Date.now()) * 1000),
          serviceWindowExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
        update: {
          branchId: branchId ?? undefined,
          status: 'OPEN',
          unreadCount: { increment: 1 },
          lastMessageAt: new Date(Number(msg.timestamp || Date.now()) * 1000),
          serviceWindowExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      })

      const parsed = parseInboundMessage(msg)
      const saved = await prisma.whatsAppMessage.create({
        data: {
          conversationId: conversation.id,
          metaMessageId: metaMessageId || null,
          direction: 'INBOUND',
          messageType: parsed.messageType,
          textContent: parsed.textContent,
          mediaRef: parsed.mediaRef,
          deliveryStatus: 'RECEIVED',
          timestamp: new Date(Number(msg.timestamp || Date.now()) * 1000),
          rawJson: JSON.stringify(msg),
        },
      })

      onRealtime?.({
        kind: 'whatsapp.message',
        businessId,
        branchId,
        conversationId: conversation.id,
        message: saved,
      })
      onRealtime?.({
        kind: 'whatsapp.conversation',
        businessId,
        branchId,
        conversation,
      })

      await enqueueJob('automation', {
        businessId,
        branchId,
        conversationId: conversation.id,
        messageId: saved.id,
        text: parsed.textContent,
        contactWaId: waId,
      })
    }
  }

  async function processStatusJob(payload) {
    const statuses = Array.isArray(payload.value?.statuses) ? payload.value.statuses : []
    for (const st of statuses) {
      const metaMessageId = String(st.id || '')
      if (!metaMessageId) continue
      const status = mapMetaStatus(st.status)
      const updated = await prisma.whatsAppMessage.updateMany({
        where: { metaMessageId },
        data: {
          deliveryStatus: status,
          errorDetails: st.errors ? JSON.stringify(st.errors) : undefined,
        },
      })
      if (updated.count) {
        const msg = await prisma.whatsAppMessage.findUnique({
          where: { metaMessageId },
          include: { conversation: true },
        })
        if (msg) {
          onRealtime?.({
            kind: 'whatsapp.message_status',
            businessId: msg.conversation.businessId,
            branchId: msg.conversation.branchId,
            conversationId: msg.conversationId,
            messageId: msg.id,
            deliveryStatus: status,
          })
        }
      }
    }
  }

  return {
    ingestWebhookPayload,
    processWebhookJob,
    processInboundJob,
    processStatusJob,
  }
}

function parseInboundMessage(msg) {
  const type = String(msg.type || 'unknown')
  if (type === 'text') {
    return { messageType: 'text', textContent: msg.text?.body || '', mediaRef: null }
  }
  if (type === 'image') {
    return {
      messageType: 'image',
      textContent: msg.image?.caption || null,
      mediaRef: msg.image?.id || null,
    }
  }
  if (type === 'audio') {
    return { messageType: 'audio', textContent: null, mediaRef: msg.audio?.id || null }
  }
  if (type === 'video') {
    return {
      messageType: 'video',
      textContent: msg.video?.caption || null,
      mediaRef: msg.video?.id || null,
    }
  }
  if (type === 'document') {
    return {
      messageType: 'document',
      textContent: msg.document?.filename || msg.document?.caption || null,
      mediaRef: msg.document?.id || null,
    }
  }
  if (type === 'location') {
    return {
      messageType: 'location',
      textContent: JSON.stringify(msg.location || {}),
      mediaRef: null,
    }
  }
  if (type === 'interactive') {
    return {
      messageType: 'interactive',
      textContent: JSON.stringify(msg.interactive || {}),
      mediaRef: null,
    }
  }
  return { messageType: type || 'unknown', textContent: null, mediaRef: null }
}

function mapMetaStatus(status) {
  const s = String(status || '').toLowerCase()
  if (s === 'sent') return 'SENT'
  if (s === 'delivered') return 'DELIVERED'
  if (s === 'read') return 'READ'
  if (s === 'failed') return 'FAILED'
  return s.toUpperCase() || 'PENDING'
}
