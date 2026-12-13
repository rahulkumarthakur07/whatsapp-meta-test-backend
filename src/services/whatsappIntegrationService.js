/**
 * Multi-tenant WhatsApp integration CRUD + Embedded Signup connect.
 */

import {
  discoverWhatsAppAssets,
  exchangeEmbeddedSignupCode,
  fetchPhoneDetails,
  registerPhoneNumber,
  subscribeWabaApps,
} from '../../whatsappOauth.js'

/**
 * @param {object} deps
 * @param {import('@prisma/client').PrismaClient} deps.prisma
 * @param {{ encrypt: Function, decrypt: Function, maskToken: Function }} deps.crypto
 * @param {string} deps.apiVersion
 * @param {() => { metaAppId: string, metaAppSecret: string }} deps.getMetaApp
 */
export function createWhatsAppIntegrationService(deps) {
  const { prisma, crypto, apiVersion, getMetaApp } = deps

  function publicIntegration(row, phones = []) {
    return {
      id: row.id,
      businessId: row.businessId,
      wabaId: row.wabaId,
      status: row.status,
      wabaSubscribed: row.wabaSubscribed,
      wabaSubscribedAt: row.wabaSubscribedAt,
      tokenExpiresAt: row.tokenExpiresAt,
      hasAccessToken: Boolean(row.accessTokenEnc),
      lastError: row.lastError,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      phoneNumbers: phones.map(publicPhone),
    }
  }

  function publicPhone(p) {
    return {
      id: p.id,
      integrationId: p.integrationId,
      branchId: p.branchId,
      metaPhoneNumberId: p.metaPhoneNumberId,
      displayPhoneNumber: p.displayPhoneNumber,
      verifiedName: p.verifiedName,
      qualityRating: p.qualityRating,
      status: p.status,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }
  }

  async function listIntegrations(businessId) {
    const rows = await prisma.whatsAppIntegration.findMany({
      where: { businessId },
      include: { phoneNumbers: true },
      orderBy: { createdAt: 'desc' },
    })
    return rows.map((r) => publicIntegration(r, r.phoneNumbers))
  }

  async function getDecryptedToken(integrationId) {
    const row = await prisma.whatsAppIntegration.findUnique({ where: { id: integrationId } })
    if (!row?.accessTokenEnc) return null
    return crypto.decrypt({
      ciphertext: row.accessTokenEnc,
      iv: row.accessTokenIv,
      tag: row.accessTokenTag,
    })
  }

  /**
   * Complete Embedded Signup for a lab business.
   */
  async function connectWithOAuth(opts) {
    const businessId = opts.businessId
    const business = await prisma.labBusiness.findUnique({ where: { id: businessId } })
    if (!business) return { ok: false, error: 'Business not found', status: 404 }

    const meta = getMetaApp()
    const exchanged = await exchangeEmbeddedSignupCode({
      appId: meta.metaAppId,
      appSecret: meta.metaAppSecret,
      code: opts.code,
      redirectUri: opts.redirectUri || '',
      apiVersion,
    })
    if (!exchanged.ok) {
      return {
        ok: false,
        error: exchanged.error,
        meta: exchanged.meta,
        hint: exchanged.hint,
        redirectUriUsed: exchanged.redirectUriUsed,
        status: 400,
      }
    }

    let phoneNumberId = String(opts.phoneNumberId || '').trim()
    let wabaId = String(opts.wabaId || '').trim()
    let discoveredDisplay = null
    let discoveredName = null

    // Browser postMessage often misses phone_number_id; discover from Graph with the token.
    if (!phoneNumberId || !wabaId) {
      const discovered = await discoverWhatsAppAssets({
        accessToken: exchanged.accessToken,
        preferredWabaId: wabaId || undefined,
        preferredPhoneNumberId: phoneNumberId || undefined,
        apiVersion,
      })
      if (!discovered.ok) {
        return { ok: false, error: discovered.error, status: 400 }
      }
      phoneNumberId = discovered.phoneNumberId
      wabaId = discovered.wabaId
      discoveredDisplay = discovered.displayPhoneNumber
      discoveredName = discovered.verifiedName
    }

    if (!phoneNumberId) {
      return {
        ok: false,
        error: 'phone_number_id required from WA_EMBEDDED_SIGNUP session',
        status: 400,
      }
    }
    if (!wabaId) {
      return { ok: false, error: 'waba_id required from Embedded Signup', status: 400 }
    }

    const phoneConflict = await assertPhoneAvailable(phoneNumberId, businessId)
    if (!phoneConflict.ok) return phoneConflict

    if (opts.pin) {
      await registerPhoneNumber({
        accessToken: exchanged.accessToken,
        phoneNumberId,
        apiVersion,
        pin: opts.pin,
      })
    }

    const details = await fetchPhoneDetails({
      accessToken: exchanged.accessToken,
      phoneNumberId,
      apiVersion,
    })

    let wabaSubscribed = false
    const sub = await subscribeWabaApps({
      accessToken: exchanged.accessToken,
      wabaId,
      apiVersion,
    })
    wabaSubscribed = Boolean(sub.ok)

    const enc = crypto.encrypt(exchanged.accessToken)
    const expiresAt =
      exchanged.expiresIn && Number(exchanged.expiresIn)
        ? new Date(Date.now() + Number(exchanged.expiresIn) * 1000)
        : null

    const result = await prisma.$transaction(async (tx) => {
      const integration = await tx.whatsAppIntegration.upsert({
        where: { businessId_wabaId: { businessId, wabaId } },
        create: {
          businessId,
          wabaId,
          accessTokenEnc: enc.ciphertext,
          accessTokenIv: enc.iv,
          accessTokenTag: enc.tag,
          tokenExpiresAt: expiresAt,
          status: 'CONNECTED',
          wabaSubscribed,
          wabaSubscribedAt: wabaSubscribed ? new Date() : null,
          lastError: sub.ok ? null : String(sub.error || 'subscribe failed'),
        },
        update: {
          accessTokenEnc: enc.ciphertext,
          accessTokenIv: enc.iv,
          accessTokenTag: enc.tag,
          tokenExpiresAt: expiresAt,
          status: 'CONNECTED',
          wabaSubscribed,
          wabaSubscribedAt: wabaSubscribed ? new Date() : null,
          lastError: sub.ok ? null : String(sub.error || 'subscribe failed'),
        },
      })

      const phone = await tx.whatsAppPhoneNumber.upsert({
        where: { metaPhoneNumberId: phoneNumberId },
        create: {
          integrationId: integration.id,
          branchId: opts.branchId || null,
          metaPhoneNumberId: phoneNumberId,
          displayPhoneNumber: details.ok
            ? details.displayPhoneNumber
            : discoveredDisplay,
          verifiedName: details.ok ? details.verifiedName : discoveredName,
          qualityRating: details.ok ? details.qualityRating || null : null,
          status: 'CONNECTED',
        },
        update: {
          integrationId: integration.id,
          branchId: opts.branchId !== undefined ? opts.branchId || null : undefined,
          displayPhoneNumber: details.ok
            ? details.displayPhoneNumber
            : discoveredDisplay || undefined,
          verifiedName: details.ok ? details.verifiedName : discoveredName || undefined,
          qualityRating: details.ok ? details.qualityRating || null : undefined,
          status: 'CONNECTED',
        },
      })

      return { integration, phone }
    })

    const phones = await prisma.whatsAppPhoneNumber.findMany({
      where: { integrationId: result.integration.id },
    })
    return {
      ok: true,
      integration: publicIntegration(result.integration, phones),
      phone: publicPhone(result.phone),
      note: 'Connected via Embedded Signup; token encrypted at rest',
    }
  }

  /** Block stealing a Meta phone_number_id already owned by another lab business. */
  async function assertPhoneAvailable(phoneNumberId, businessId) {
    const existing = await prisma.whatsAppPhoneNumber.findUnique({
      where: { metaPhoneNumberId: phoneNumberId },
      include: { integration: true },
    })
    if (existing && existing.integration.businessId !== businessId) {
      return {
        ok: false,
        error: 'This WhatsApp number is already connected to another business',
        status: 409,
      }
    }
    return { ok: true }
  }

  async function connectManual(opts) {
    const business = await prisma.labBusiness.findUnique({ where: { id: opts.businessId } })
    if (!business) return { ok: false, error: 'Business not found', status: 404 }
    const accessToken = String(opts.accessToken || '').trim()
    const phoneNumberId = String(opts.phoneNumberId || '').trim()
    const wabaId = String(opts.wabaId || `manual_${phoneNumberId}`).trim()
    if (!accessToken || !phoneNumberId) {
      return { ok: false, error: 'accessToken and phoneNumberId required', status: 400 }
    }
    const phoneConflict = await assertPhoneAvailable(phoneNumberId, opts.businessId)
    if (!phoneConflict.ok) return phoneConflict
    const isLabLocal = accessToken.startsWith('lab_local') || accessToken === 'lab'
    const details = isLabLocal
      ? {
          ok: true,
          displayPhoneNumber: opts.displayPhoneNumber || '+977-lab',
          verifiedName: opts.verifiedName || 'Lab Number',
          qualityRating: null,
        }
      : await fetchPhoneDetails({ accessToken, phoneNumberId, apiVersion })
    let wabaSubscribed = false
    if (opts.wabaId && !isLabLocal) {
      const sub = await subscribeWabaApps({ accessToken, wabaId, apiVersion })
      wabaSubscribed = Boolean(sub.ok)
    }
    const enc = crypto.encrypt(accessToken)
    const result = await prisma.$transaction(async (tx) => {
      const integration = await tx.whatsAppIntegration.upsert({
        where: { businessId_wabaId: { businessId: opts.businessId, wabaId } },
        create: {
          businessId: opts.businessId,
          wabaId,
          accessTokenEnc: enc.ciphertext,
          accessTokenIv: enc.iv,
          accessTokenTag: enc.tag,
          status: 'CONNECTED',
          wabaSubscribed: isLabLocal ? true : wabaSubscribed,
          wabaSubscribedAt: isLabLocal || wabaSubscribed ? new Date() : null,
        },
        update: {
          accessTokenEnc: enc.ciphertext,
          accessTokenIv: enc.iv,
          accessTokenTag: enc.tag,
          status: 'CONNECTED',
          wabaSubscribed: isLabLocal ? true : wabaSubscribed,
          wabaSubscribedAt: isLabLocal || wabaSubscribed ? new Date() : null,
        },
      })
      const phone = await tx.whatsAppPhoneNumber.upsert({
        where: { metaPhoneNumberId: phoneNumberId },
        create: {
          integrationId: integration.id,
          branchId: opts.branchId || null,
          metaPhoneNumberId: phoneNumberId,
          displayPhoneNumber: details.ok ? details.displayPhoneNumber : null,
          verifiedName: details.ok ? details.verifiedName : null,
          status: 'CONNECTED',
        },
        update: {
          integrationId: integration.id,
          branchId: opts.branchId !== undefined ? opts.branchId || null : undefined,
          displayPhoneNumber: details.ok ? details.displayPhoneNumber : undefined,
          verifiedName: details.ok ? details.verifiedName : undefined,
          status: 'CONNECTED',
        },
      })
      return { integration, phone }
    })
    const phones = await prisma.whatsAppPhoneNumber.findMany({
      where: { integrationId: result.integration.id },
    })
    return {
      ok: true,
      integration: publicIntegration(result.integration, phones),
      phone: publicPhone(result.phone),
    }
  }

  async function disconnectIntegration(integrationId, businessId) {
    const row = await prisma.whatsAppIntegration.findFirst({
      where: { id: integrationId, businessId },
    })
    if (!row) return { ok: false, error: 'Integration not found', status: 404 }
    await prisma.whatsAppIntegration.update({
      where: { id: integrationId },
      data: {
        status: 'DISCONNECTED',
        accessTokenEnc: '',
        accessTokenIv: '',
        accessTokenTag: '',
        wabaSubscribed: false,
      },
    })
    await prisma.whatsAppPhoneNumber.updateMany({
      where: { integrationId },
      data: { status: 'DISCONNECTED', branchId: null },
    })
    return { ok: true }
  }

  /** Disconnect one phone (branch Connect WhatsApp). Clears token if last phone. */
  async function disconnectPhone(phoneRowId, businessId) {
    const phone = await prisma.whatsAppPhoneNumber.findUnique({
      where: { id: phoneRowId },
      include: { integration: true },
    })
    if (!phone || phone.integration.businessId !== businessId) {
      return { ok: false, error: 'Phone number not found', status: 404 }
    }
    await prisma.whatsAppPhoneNumber.update({
      where: { id: phoneRowId },
      data: { status: 'DISCONNECTED', branchId: null },
    })
    const remaining = await prisma.whatsAppPhoneNumber.count({
      where: { integrationId: phone.integrationId, status: 'CONNECTED' },
    })
    if (remaining === 0) {
      await prisma.whatsAppIntegration.update({
        where: { id: phone.integrationId },
        data: {
          status: 'DISCONNECTED',
          accessTokenEnc: '',
          accessTokenIv: '',
          accessTokenTag: '',
          wabaSubscribed: false,
        },
      })
    }
    return { ok: true, phoneId: phoneRowId }
  }

  function getEmbeddedSignupPublicConfig() {
    const meta = getMetaApp()
    const embeddedSignupConfigId = String(meta.embeddedSignupConfigId || '').trim()
    return {
      configured: Boolean(meta.metaAppId && meta.metaAppSecret && embeddedSignupConfigId),
      metaAppId: meta.metaAppId || '',
      embeddedSignupConfigId,
      graphApiVersion: apiVersion,
      hasMetaAppSecret: Boolean(meta.metaAppSecret),
    }
  }

  async function assignPhoneToBranch(phoneRowId, businessId, branchId) {
    const phone = await prisma.whatsAppPhoneNumber.findUnique({
      where: { id: phoneRowId },
      include: { integration: true },
    })
    if (!phone || phone.integration.businessId !== businessId) {
      return { ok: false, error: 'Phone number not found', status: 404 }
    }
    if (branchId) {
      const branch = await prisma.labBranch.findFirst({
        where: { id: branchId, businessId },
      })
      if (!branch) return { ok: false, error: 'Branch not found', status: 404 }
    }
    const updated = await prisma.whatsAppPhoneNumber.update({
      where: { id: phoneRowId },
      data: { branchId: branchId || null },
    })
    return { ok: true, phone: publicPhone(updated) }
  }

  async function resolveByMetaPhoneNumberId(metaPhoneNumberId) {
    const phone = await prisma.whatsAppPhoneNumber.findUnique({
      where: { metaPhoneNumberId: String(metaPhoneNumberId) },
      include: {
        integration: true,
        branch: true,
      },
    })
    if (!phone || phone.integration.status === 'DISCONNECTED') return null
    return phone
  }

  return {
    publicIntegration,
    publicPhone,
    listIntegrations,
    getDecryptedToken,
    connectWithOAuth,
    connectManual,
    disconnectIntegration,
    disconnectPhone,
    assignPhoneToBranch,
    resolveByMetaPhoneNumberId,
    getEmbeddedSignupPublicConfig,
  }
}
