/**
 * Centralized outbound WhatsApp messaging (permission + window + enqueue + Graph send).
 */

/**
 * @param {object} deps
 * @param {import('@prisma/client').PrismaClient} deps.prisma
 * @param {ReturnType<import('./whatsappIntegrationService.js').createWhatsAppIntegrationService>} deps.integrations
 * @param {(type: string, payload: object, opts?: object) => Promise<object>} deps.enqueueJob
 * @param {string} deps.apiVersion
 * @param {(event: object) => void} [deps.onRealtime]
 */
export function createWhatsAppMessagingService(deps) {
  const { prisma, integrations, enqueueJob, apiVersion, onRealtime } = deps

  /**
   * @param {object} opts
   * @param {string} opts.conversationId
   * @param {string} opts.businessId
   * @param {string} [opts.staffId]
   * @param {string} [opts.text]
   * @param {string} [opts.messageType]
   * @param {boolean} [opts.isInternalNote]
   * @param {string} [opts.templateName]
   * @param {string} [opts.templateLanguage]
   */
  async function sendToConversation(opts) {
    const conversation = await prisma.whatsAppConversation.findFirst({
      where: { id: opts.conversationId, businessId: opts.businessId },
      include: {
        contact: true,
        phoneNumber: { include: { integration: true } },
      },
    })
    if (!conversation) return { ok: false, error: 'Conversation not found', status: 404 }

    if (opts.isInternalNote) {
      const note = await prisma.whatsAppMessage.create({
        data: {
          conversationId: conversation.id,
          direction: 'INTERNAL_NOTE',
          messageType: 'text',
          textContent: String(opts.text || ''),
          deliveryStatus: 'RECEIVED',
          isInternalNote: true,
        },
      })
      onRealtime?.({
        kind: 'whatsapp.message',
        businessId: conversation.businessId,
        branchId: conversation.branchId,
        conversationId: conversation.id,
        message: note,
      })
      return { ok: true, message: note, note: 'Internal note — not sent to WhatsApp' }
    }

    const text = String(opts.text || '').trim()
    const messageType = String(opts.messageType || 'text')
    if (messageType === 'text' && !text) {
      return { ok: false, error: 'Message text required', status: 400 }
    }

    const windowOk =
      conversation.serviceWindowExpiresAt &&
      conversation.serviceWindowExpiresAt.getTime() > Date.now()

    if (!windowOk && !opts.templateName) {
      return {
        ok: false,
        error:
          'Outside 24-hour customer service window — use an approved template message',
        status: 400,
        code: 'SERVICE_WINDOW_CLOSED',
      }
    }

    const pending = await prisma.whatsAppMessage.create({
      data: {
        conversationId: conversation.id,
        direction: 'OUTBOUND',
        messageType: opts.templateName ? 'template' : messageType,
        textContent: text || opts.templateName || null,
        deliveryStatus: 'PENDING',
        isInternalNote: false,
      },
    })

    await enqueueJob(
      'outbound',
      {
        messageId: pending.id,
        conversationId: conversation.id,
        businessId: conversation.businessId,
        staffId: opts.staffId || null,
        templateName: opts.templateName || null,
        templateLanguage: opts.templateLanguage || 'en',
      },
      { jobId: `outbound_${pending.id}`, attempts: 5 },
    )

    return { ok: true, message: pending, queued: true }
  }

  async function processOutboundJob(payload) {
    const message = await prisma.whatsAppMessage.findUnique({
      where: { id: payload.messageId },
      include: {
        conversation: {
          include: {
            contact: true,
            phoneNumber: { include: { integration: true } },
          },
        },
      },
    })
    if (!message || message.isInternalNote) return
    if (message.metaMessageId) return // already sent (idempotent)
    if (message.deliveryStatus === 'FAILED' && message.errorDetails?.includes('permanent')) return

    const conversation = message.conversation
    const integration = conversation.phoneNumber.integration
    if (integration.status !== 'CONNECTED') {
      await prisma.whatsAppMessage.update({
        where: { id: message.id },
        data: {
          deliveryStatus: 'FAILED',
          errorDetails: 'permanent: integration not connected',
        },
      })
      return
    }

    const token = await integrations.getDecryptedToken(integration.id)
    if (!token) {
      await prisma.whatsAppMessage.update({
        where: { id: message.id },
        data: {
          deliveryStatus: 'FAILED',
          errorDetails: 'permanent: missing access token',
        },
      })
      return
    }

    const to = conversation.contact.waId
    const phoneNumberId = conversation.phoneNumber.metaPhoneNumberId
    let body
    if (payload.templateName) {
      body = {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: payload.templateName,
          language: { code: payload.templateLanguage || 'en' },
        },
      }
    } else {
      body = {
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { preview_url: false, body: message.textContent || '' },
      }
    }

    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) {
      const permanent = response.status === 400 || response.status === 401 || response.status === 403
      await prisma.whatsAppMessage.update({
        where: { id: message.id },
        data: {
          deliveryStatus: 'FAILED',
          errorDetails: `${permanent ? 'permanent: ' : ''}${result?.error?.message || `HTTP ${response.status}`}`,
        },
      })
      if (!permanent) throw new Error(result?.error?.message || 'Send failed')
      return
    }

    const metaMessageId = result?.messages?.[0]?.id || null
    const updated = await prisma.whatsAppMessage.update({
      where: { id: message.id },
      data: {
        metaMessageId,
        deliveryStatus: 'SENT',
      },
    })
    await prisma.whatsAppConversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: new Date() },
    })
    onRealtime?.({
      kind: 'whatsapp.message',
      businessId: conversation.businessId,
      branchId: conversation.branchId,
      conversationId: conversation.id,
      message: updated,
    })
  }

  return {
    sendToConversation,
    processOutboundJob,
  }
}
