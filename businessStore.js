/**
 * Multi-business WhatsApp connections for the lab.
 * Each business has its own Cloud API token + phone number id.
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   createdAt: string,
 *   updatedAt: string,
 *   whatsapp: {
 *     status: 'disconnected' | 'connected' | 'needs_reauth',
 *     phoneNumberId: string | null,
 *     wabaId: string | null,
 *     displayPhoneNumber: string | null,
 *     verifiedName: string | null,
 *     accessToken: string | null,
 *     tokenObtainedAt: string | null,
 *     connectedAt: string | null,
 *     wabaSubscribed: boolean,
 *     wabaSubscribedAt: string | null,
 *   },
 *   autoReplyEnabled: boolean,
 * }} Business
 */

/**
 * @param {string} dataDir
 */
export function createBusinessStore(dataDir) {
  const filePath = path.join(dataDir, 'businesses.json')

  /** @type {Business[]} */
  let businesses = []

  function ensureDir() {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })
  }

  function load() {
    try {
      if (!fs.existsSync(filePath)) {
        businesses = []
        return
      }
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      businesses = Array.isArray(raw?.businesses) ? raw.businesses : []
    } catch {
      businesses = []
    }
  }

  function persist() {
    ensureDir()
    fs.writeFileSync(
      filePath,
      JSON.stringify({ businesses, updatedAt: new Date().toISOString() }, null, 2),
      'utf8',
    )
  }

  function nowIso() {
    return new Date().toISOString()
  }

  function makeId() {
    return `biz_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
  }

  function emptyWhatsApp() {
    return {
      status: /** @type {'disconnected'} */ ('disconnected'),
      phoneNumberId: null,
      wabaId: null,
      displayPhoneNumber: null,
      verifiedName: null,
      accessToken: null,
      tokenObtainedAt: null,
      connectedAt: null,
      wabaSubscribed: false,
      wabaSubscribedAt: null,
    }
  }

  /**
   * @param {Business} b
   */
  function publicBusiness(b) {
    const token = b.whatsapp?.accessToken || ''
    return {
      id: b.id,
      name: b.name,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      autoReplyEnabled: Boolean(b.autoReplyEnabled),
      whatsapp: {
        status: b.whatsapp?.status || 'disconnected',
        phoneNumberId: b.whatsapp?.phoneNumberId || null,
        wabaId: b.whatsapp?.wabaId || null,
        displayPhoneNumber: b.whatsapp?.displayPhoneNumber || null,
        verifiedName: b.whatsapp?.verifiedName || null,
        connectedAt: b.whatsapp?.connectedAt || null,
        wabaSubscribed: Boolean(b.whatsapp?.wabaSubscribed),
        wabaSubscribedAt: b.whatsapp?.wabaSubscribedAt || null,
        hasAccessToken: Boolean(token),
        accessTokenMasked: token
          ? token.length <= 8
            ? '••••••••'
            : `${'•'.repeat(Math.min(20, token.length - 4))}${token.slice(-4)}`
          : null,
      },
    }
  }

  load()

  return {
    list() {
      return businesses.map(publicBusiness)
    },

    /** @param {string} id */
    get(id) {
      return businesses.find((b) => b.id === id) || null
    },

    /** @param {string} id */
    getPublic(id) {
      const b = this.get(id)
      return b ? publicBusiness(b) : null
    },

    /** @param {string} phoneNumberId */
    findByPhoneNumberId(phoneNumberId) {
      const id = String(phoneNumberId || '').trim()
      if (!id) return null
      return businesses.find((b) => b.whatsapp?.phoneNumberId === id) || null
    },

    /**
     * @param {{ name?: string, autoReplyEnabled?: boolean }} input
     */
    create(input = {}) {
      const name = String(input.name || 'Untitled business').trim() || 'Untitled business'
      const biz = {
        id: makeId(),
        name,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        autoReplyEnabled: input.autoReplyEnabled !== false,
        whatsapp: emptyWhatsApp(),
      }
      businesses.unshift(biz)
      persist()
      return publicBusiness(biz)
    },

    /**
     * @param {string} id
     * @param {{ name?: string, autoReplyEnabled?: boolean }} patch
     */
    update(id, patch = {}) {
      const biz = this.get(id)
      if (!biz) return null
      if (typeof patch.name === 'string' && patch.name.trim()) biz.name = patch.name.trim()
      if (typeof patch.autoReplyEnabled === 'boolean') biz.autoReplyEnabled = patch.autoReplyEnabled
      biz.updatedAt = nowIso()
      persist()
      return publicBusiness(biz)
    },

    /** @param {string} id */
    remove(id) {
      const before = businesses.length
      businesses = businesses.filter((b) => b.id !== id)
      if (businesses.length === before) return false
      persist()
      return true
    },

    /**
     * @param {string} id
     * @param {{
     *   accessToken: string,
     *   phoneNumberId: string,
     *   wabaId?: string | null,
     *   displayPhoneNumber?: string | null,
     *   verifiedName?: string | null,
     *   wabaSubscribed?: boolean,
     * }} connection
     */
    connectWhatsApp(id, connection) {
      const biz = this.get(id)
      if (!biz) return null
      const token = String(connection.accessToken || '').trim()
      const phoneNumberId = String(connection.phoneNumberId || '').trim()
      if (!token || !phoneNumberId) {
        throw new Error('accessToken and phoneNumberId are required')
      }
      // One phone number id → one business
      for (const other of businesses) {
        if (other.id !== id && other.whatsapp?.phoneNumberId === phoneNumberId) {
          throw new Error(`Phone number id ${phoneNumberId} is already linked to another business`)
        }
      }
      biz.whatsapp = {
        ...emptyWhatsApp(),
        status: 'connected',
        accessToken: token,
        phoneNumberId,
        wabaId: connection.wabaId ? String(connection.wabaId) : null,
        displayPhoneNumber: connection.displayPhoneNumber || null,
        verifiedName: connection.verifiedName || null,
        tokenObtainedAt: nowIso(),
        connectedAt: nowIso(),
        wabaSubscribed: Boolean(connection.wabaSubscribed),
        wabaSubscribedAt: connection.wabaSubscribed ? nowIso() : null,
      }
      biz.updatedAt = nowIso()
      persist()
      return publicBusiness(biz)
    },

    /**
     * @param {string} id
     * @param {Partial<Business['whatsapp']>} patch
     */
    patchWhatsApp(id, patch) {
      const biz = this.get(id)
      if (!biz) return null
      biz.whatsapp = { ...biz.whatsapp, ...patch }
      biz.updatedAt = nowIso()
      persist()
      return publicBusiness(biz)
    },

    /** @param {string} id */
    disconnectWhatsApp(id) {
      const biz = this.get(id)
      if (!biz) return null
      biz.whatsapp = emptyWhatsApp()
      biz.updatedAt = nowIso()
      persist()
      return publicBusiness(biz)
    },

    /** Raw token for Graph calls (never return to browser). */
    getAccessToken(id) {
      return this.get(id)?.whatsapp?.accessToken || null
    },

    count() {
      return businesses.length
    },

    connectedCount() {
      return businesses.filter((b) => b.whatsapp?.status === 'connected' && b.whatsapp?.accessToken)
        .length
    },
  }
}
