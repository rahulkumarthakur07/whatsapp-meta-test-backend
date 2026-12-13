/**
 * Superadmin platform settings (Playground Meta + global AI).
 * Stored in Postgres LabPlatformSettings (singleton id=default).
 * Secrets encrypted at rest. Env + old JSON files used only for first-boot migrate.
 */

import fs from 'node:fs'
import path from 'node:path'

/**
 * @typedef {object} PlaygroundSettings
 * @property {string} metaAppId
 * @property {string} metaAppSecret
 * @property {string} embeddedSignupConfigId
 * @property {string} publicBaseUrl
 * @property {string} notes
 * @property {Record<string, string>} custom
 * @property {string | null} updatedAt
 * @property {string} inworldApiKey
 * @property {string} groqApiKey
 * @property {string} inworldModel
 * @property {string} inworldVoiceId
 * @property {string} inworldTtsModel
 * @property {string} responseMode
 * @property {string} knowledgeDocument
 */

/**
 * Meta wants only the numeric Configuration ID.
 * @param {string} raw
 */
export function normalizeEmbeddedSignupConfigId(raw) {
  const value = String(raw || '').trim()
  if (!value) return ''
  try {
    if (value.includes('config_id=')) {
      const fromQuery = new URL(value, 'https://business.facebook.com').searchParams.get('config_id')
      if (fromQuery && /^\d+$/.test(fromQuery)) return fromQuery
    }
  } catch {
    // not a URL
  }
  const match = value.match(/config_id=(\d+)/i) || value.match(/^(\d+)$/)
  return match ? match[1] : value
}

function emptySettings() {
  return {
    metaAppId: '',
    metaAppSecret: '',
    embeddedSignupConfigId: '',
    publicBaseUrl: '',
    notes: '',
    custom: {},
    updatedAt: null,
    inworldApiKey: '',
    groqApiKey: '',
    inworldModel: '',
    inworldVoiceId: '',
    inworldTtsModel: '',
    responseMode: 'text',
    knowledgeDocument: '',
  }
}

function seedFromEnv() {
  const s = emptySettings()
  s.metaAppId = process.env.META_APP_ID || ''
  s.metaAppSecret = process.env.META_APP_SECRET || ''
  s.embeddedSignupConfigId = normalizeEmbeddedSignupConfigId(
    process.env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID ||
      process.env.WHATSAPP_EMBEDDED_CONFIG_ID ||
      process.env.META_EMBEDDED_SIGNUP_CONFIG_ID ||
      process.env.META_EMBEDDED_CONFIG_ID ||
      '',
  )
  s.publicBaseUrl = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '')
  s.inworldApiKey = process.env.INWORLD_API_KEY || ''
  s.groqApiKey = process.env.GROQ_API_KEY || ''
  s.inworldModel = process.env.INWORLD_MODEL || ''
  s.inworldVoiceId = process.env.INWORLD_TTS_VOICE || ''
  s.inworldTtsModel = process.env.INWORLD_TTS_MODEL || ''
  s.responseMode = process.env.AUTO_REPLY_RESPONSE_MODE || 'text'
  return s
}

function readJsonFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function encryptSecret(crypto, plaintext) {
  const value = String(plaintext || '')
  if (!value) return { enc: '', iv: '', tag: '' }
  const parts = crypto.encrypt(value)
  return { enc: parts.ciphertext, iv: parts.iv, tag: parts.tag }
}

function decryptSecret(crypto, enc, iv, tag) {
  if (!enc || !iv || !tag) return ''
  try {
    return crypto.decrypt({ ciphertext: enc, iv, tag })
  } catch (err) {
    console.warn('[platform-settings] decrypt failed', err instanceof Error ? err.message : err)
    return ''
  }
}

/**
 * @param {object} deps
 * @param {import('@prisma/client').PrismaClient} deps.prisma
 * @param {{ encrypt: Function, decrypt: Function }} deps.crypto
 * @param {string} deps.dataDir
 */
export function createPlaygroundSettingsStore(deps) {
  const { prisma, crypto, dataDir } = deps
  /** @type {PlaygroundSettings} */
  let settings = emptySettings()
  let ready = false
  /** @type {Promise<void> | null} */
  let persistChain = null

  function get() {
    return {
      ...settings,
      custom: { ...settings.custom },
    }
  }

  function getPublic() {
    const s = get()
    const secret = s.metaAppSecret || ''
    return {
      ...s,
      metaAppSecret: '',
      hasMetaAppSecret: Boolean(secret),
      metaAppSecretMasked: secret
        ? secret.length <= 6
          ? '••••••'
          : `${secret.slice(0, 2)}…${secret.slice(-2)}`
        : null,
      inworldApiKey: '',
      groqApiKey: '',
      hasInworldApiKey: Boolean(s.inworldApiKey),
      hasGroqApiKey: Boolean(s.groqApiKey),
    }
  }

  async function writeDb() {
    const meta = encryptSecret(crypto, settings.metaAppSecret)
    const inworld = encryptSecret(crypto, settings.inworldApiKey)
    const groq = encryptSecret(crypto, settings.groqApiKey)
    await prisma.labPlatformSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        metaAppId: settings.metaAppId,
        metaAppSecretEnc: meta.enc,
        metaAppSecretIv: meta.iv,
        metaAppSecretTag: meta.tag,
        embeddedSignupConfigId: settings.embeddedSignupConfigId,
        publicBaseUrl: settings.publicBaseUrl,
        notes: settings.notes,
        customJson: JSON.stringify(settings.custom || {}),
        inworldApiKeyEnc: inworld.enc,
        inworldApiKeyIv: inworld.iv,
        inworldApiKeyTag: inworld.tag,
        groqApiKeyEnc: groq.enc,
        groqApiKeyIv: groq.iv,
        groqApiKeyTag: groq.tag,
        inworldModel: settings.inworldModel,
        inworldVoiceId: settings.inworldVoiceId,
        inworldTtsModel: settings.inworldTtsModel,
        responseMode: settings.responseMode || 'text',
        knowledgeDocument: settings.knowledgeDocument || '',
      },
      update: {
        metaAppId: settings.metaAppId,
        metaAppSecretEnc: meta.enc,
        metaAppSecretIv: meta.iv,
        metaAppSecretTag: meta.tag,
        embeddedSignupConfigId: settings.embeddedSignupConfigId,
        publicBaseUrl: settings.publicBaseUrl,
        notes: settings.notes,
        customJson: JSON.stringify(settings.custom || {}),
        inworldApiKeyEnc: inworld.enc,
        inworldApiKeyIv: inworld.iv,
        inworldApiKeyTag: inworld.tag,
        groqApiKeyEnc: groq.enc,
        groqApiKeyIv: groq.iv,
        groqApiKeyTag: groq.tag,
        inworldModel: settings.inworldModel,
        inworldVoiceId: settings.inworldVoiceId,
        inworldTtsModel: settings.inworldTtsModel,
        responseMode: settings.responseMode || 'text',
        knowledgeDocument: settings.knowledgeDocument || '',
      },
    })
    settings.updatedAt = new Date().toISOString()
  }

  function queuePersist() {
    persistChain = (persistChain || Promise.resolve())
      .then(() => writeDb())
      .catch((err) => {
        console.error('[platform-settings] persist failed', err instanceof Error ? err.message : err)
      })
    return persistChain
  }

  function applyPatch(patch = {}) {
    if (typeof patch.metaAppId === 'string') settings.metaAppId = patch.metaAppId.trim()
    if (
      typeof patch.metaAppSecret === 'string' &&
      patch.metaAppSecret.trim() &&
      !patch.metaAppSecret.includes('•')
    ) {
      settings.metaAppSecret = patch.metaAppSecret.trim()
    }
    if (typeof patch.embeddedSignupConfigId === 'string') {
      settings.embeddedSignupConfigId = normalizeEmbeddedSignupConfigId(patch.embeddedSignupConfigId)
    }
    if (typeof patch.publicBaseUrl === 'string') {
      const next = patch.publicBaseUrl.trim().replace(/\/$/, '')
      // Frontend UI host must never be stored as the webhook public base.
      if (/yetiwize\.com$/i.test(next.replace(/^https?:\/\//, '').split('/')[0] || '')) {
        // keep previous API URL; ignore frontend overwrite
      } else {
        settings.publicBaseUrl = next
      }
    }
    if (typeof patch.notes === 'string') settings.notes = patch.notes
    if (patch.custom && typeof patch.custom === 'object' && !Array.isArray(patch.custom)) {
      settings.custom = Object.fromEntries(
        Object.entries(patch.custom)
          .filter(([k, v]) => typeof k === 'string' && typeof v === 'string')
          .map(([k, v]) => [k.trim(), v]),
      )
    }
    if (typeof patch.inworldApiKey === 'string' && patch.inworldApiKey.trim() && !patch.inworldApiKey.includes('•')) {
      settings.inworldApiKey = patch.inworldApiKey.trim()
    }
    if (typeof patch.groqApiKey === 'string' && patch.groqApiKey.trim() && !patch.groqApiKey.includes('•')) {
      settings.groqApiKey = patch.groqApiKey.trim()
    }
    if (typeof patch.inworldModel === 'string' && patch.inworldModel.trim()) {
      settings.inworldModel = patch.inworldModel.trim()
    }
    if (typeof patch.inworldVoiceId === 'string' && patch.inworldVoiceId.trim()) {
      settings.inworldVoiceId = patch.inworldVoiceId.trim()
    }
    if (typeof patch.inworldTtsModel === 'string' && patch.inworldTtsModel.trim()) {
      settings.inworldTtsModel = patch.inworldTtsModel.trim()
    }
    if (typeof patch.responseMode === 'string' && patch.responseMode.trim()) {
      settings.responseMode = patch.responseMode.trim()
    }
    if (typeof patch.knowledgeDocument === 'string') {
      settings.knowledgeDocument = patch.knowledgeDocument
    }
  }

  async function init() {
    const row = await prisma.labPlatformSettings.findUnique({ where: { id: 'default' } })
    if (row) {
      let custom = {}
      try {
        custom = JSON.parse(row.customJson || '{}')
      } catch {
        custom = {}
      }
      let publicBaseUrl = (row.publicBaseUrl || '').replace(/\/$/, '')
      // Repair bad saves: frontend host was incorrectly stored as webhook base.
      if (/yetiwize\.com/i.test(publicBaseUrl)) {
        publicBaseUrl = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '')
        console.warn(
          '[platform-settings] cleared yetiwize.com from publicBaseUrl; set Playground to your Render API URL',
        )
      }
      settings = {
        metaAppId: row.metaAppId || '',
        metaAppSecret: decryptSecret(crypto, row.metaAppSecretEnc, row.metaAppSecretIv, row.metaAppSecretTag),
        embeddedSignupConfigId: normalizeEmbeddedSignupConfigId(row.embeddedSignupConfigId || ''),
        publicBaseUrl,
        notes: row.notes || '',
        custom: custom && typeof custom === 'object' ? custom : {},
        updatedAt: row.updatedAt?.toISOString?.() || null,
        inworldApiKey: decryptSecret(crypto, row.inworldApiKeyEnc, row.inworldApiKeyIv, row.inworldApiKeyTag),
        groqApiKey: decryptSecret(crypto, row.groqApiKeyEnc, row.groqApiKeyIv, row.groqApiKeyTag),
        inworldModel: row.inworldModel || '',
        inworldVoiceId: row.inworldVoiceId || '',
        inworldTtsModel: row.inworldTtsModel || '',
        responseMode: row.responseMode || 'text',
        knowledgeDocument: row.knowledgeDocument || '',
      }
      ready = true
      console.log('[platform-settings] loaded from database')
      if (row.publicBaseUrl && /yetiwize\.com/i.test(row.publicBaseUrl)) {
        queuePersist()
      }
      return
    }

    // First boot: env → old JSON files → DB
    settings = seedFromEnv()
    const pgFile = readJsonFile(path.join(dataDir, 'playground-settings.json'))
    if (pgFile && typeof pgFile === 'object') {
      applyPatch({
        metaAppId: pgFile.metaAppId,
        metaAppSecret: pgFile.metaAppSecret,
        embeddedSignupConfigId: pgFile.embeddedSignupConfigId,
        publicBaseUrl: pgFile.publicBaseUrl,
        notes: pgFile.notes,
        custom: pgFile.custom,
      })
    }
    const autoFile = readJsonFile(path.join(dataDir, 'auto-reply-settings.json'))
    if (autoFile && typeof autoFile === 'object') {
      applyPatch({
        inworldApiKey: autoFile.inworldApiKey,
        groqApiKey: autoFile.groqApiKey,
        inworldModel: autoFile.inworldModel,
        inworldVoiceId: autoFile.inworldVoiceId,
        inworldTtsModel: autoFile.inworldTtsModel,
        responseMode: autoFile.responseMode,
      })
    }
    const knowledgePath = path.join(dataDir, 'knowledge-document.txt')
    if (fs.existsSync(knowledgePath)) {
      try {
        settings.knowledgeDocument = fs.readFileSync(knowledgePath, 'utf8')
      } catch {
        // ignore
      }
    }

    await writeDb()
    ready = true
    console.log('[platform-settings] seeded database from env/files')
  }

  return {
    isReady: () => ready,
    init,
    get,
    getPublic,
    /**
     * @param {Partial<PlaygroundSettings> & { custom?: Record<string, string> }} patch
     */
    update(patch = {}) {
      applyPatch(patch)
      const pending = queuePersist()
      const pub = getPublic()
      return Object.assign(pub, {
        then: (resolve, reject) => pending.then(() => resolve(getPublic()), reject),
      })
    },
    async updateAsync(patch = {}) {
      applyPatch(patch)
      await queuePersist()
      return getPublic()
    },
    setPublicBaseUrl(url) {
      const next = String(url || '').trim().replace(/\/$/, '')
      if (!next) return getPublic()
      settings.publicBaseUrl = next
      queuePersist()
      return getPublic()
    },
    async setPublicBaseUrlAsync(url) {
      const next = String(url || '').trim().replace(/\/$/, '')
      if (!next) return getPublic()
      settings.publicBaseUrl = next
      await queuePersist()
      return getPublic()
    },
  }
}
