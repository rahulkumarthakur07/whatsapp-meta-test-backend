/**
 * Playground settings for WhatsApp Embedded Signup.
 * UI is the source of truth. Env vars are optional first-boot seeds only.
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
 */

/**
 * Meta wants only the numeric Configuration ID.
 * Admins often paste the full onboard URL by mistake.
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

/**
 * @param {string} dataDir
 */
export function createPlaygroundSettingsStore(dataDir) {
  const filePath = path.join(dataDir, 'playground-settings.json')

  /** @returns {PlaygroundSettings} */
  function emptyFromEnv() {
    return {
      metaAppId: process.env.META_APP_ID || '',
      metaAppSecret: process.env.META_APP_SECRET || '',
      embeddedSignupConfigId: normalizeEmbeddedSignupConfigId(
        process.env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID ||
          process.env.WHATSAPP_EMBEDDED_CONFIG_ID ||
          process.env.META_EMBEDDED_SIGNUP_CONFIG_ID ||
          process.env.META_EMBEDDED_CONFIG_ID ||
          '',
      ),
      publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
      notes: '',
      custom: {},
      updatedAt: null,
    }
  }

  /** @returns {PlaygroundSettings} */
  function load() {
    const base = emptyFromEnv()
    try {
      if (!fs.existsSync(filePath)) return base
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      const custom =
        raw && typeof raw.custom === 'object' && raw.custom && !Array.isArray(raw.custom)
          ? Object.fromEntries(
              Object.entries(raw.custom)
                .filter(([k, v]) => typeof k === 'string' && typeof v === 'string')
                .map(([k, v]) => [k.trim(), v]),
            )
          : {}
      return {
        metaAppId: typeof raw.metaAppId === 'string' ? raw.metaAppId : base.metaAppId,
        metaAppSecret:
          typeof raw.metaAppSecret === 'string' && raw.metaAppSecret
            ? raw.metaAppSecret
            : base.metaAppSecret,
        embeddedSignupConfigId: normalizeEmbeddedSignupConfigId(
          typeof raw.embeddedSignupConfigId === 'string' && raw.embeddedSignupConfigId.trim()
            ? raw.embeddedSignupConfigId
            : base.embeddedSignupConfigId,
        ),
        publicBaseUrl:
          typeof raw.publicBaseUrl === 'string' && raw.publicBaseUrl.trim()
            ? raw.publicBaseUrl.trim().replace(/\/$/, '')
            : base.publicBaseUrl,
        notes: typeof raw.notes === 'string' ? raw.notes : '',
        custom,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
      }
    } catch (err) {
      console.warn(
        '[playground-settings] load failed, using env/defaults',
        err instanceof Error ? err.message : err,
      )
      return base
    }
  }

  let settings = load()

  function persist() {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })
    settings.updatedAt = new Date().toISOString()
    fs.writeFileSync(filePath, JSON.stringify(settings, null, 2), 'utf8')
  }

  return {
    get() {
      return { ...settings, custom: { ...settings.custom } }
    },
    /** Safe for browser - secret masked */
    getPublic() {
      const s = this.get()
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
      }
    },
    /**
     * @param {Partial<PlaygroundSettings> & { custom?: Record<string, string> }} patch
     */
    update(patch = {}) {
      if (typeof patch.metaAppId === 'string') settings.metaAppId = patch.metaAppId.trim()
      if (typeof patch.metaAppSecret === 'string' && patch.metaAppSecret.trim() && !patch.metaAppSecret.includes('•')) {
        settings.metaAppSecret = patch.metaAppSecret.trim()
      }
      if (typeof patch.embeddedSignupConfigId === 'string') {
        settings.embeddedSignupConfigId = normalizeEmbeddedSignupConfigId(
          patch.embeddedSignupConfigId,
        )
      }
      if (typeof patch.publicBaseUrl === 'string') {
        settings.publicBaseUrl = patch.publicBaseUrl.trim().replace(/\/$/, '')
      }
      if (typeof patch.notes === 'string') settings.notes = patch.notes
      if (patch.custom && typeof patch.custom === 'object' && !Array.isArray(patch.custom)) {
        settings.custom = Object.fromEntries(
          Object.entries(patch.custom)
            .filter(([k, v]) => typeof k === 'string' && typeof v === 'string')
            .map(([k, v]) => [k.trim(), v]),
        )
      }
      persist()
      return this.getPublic()
    },
    setPublicBaseUrl(url) {
      const next = String(url || '').trim().replace(/\/$/, '')
      if (!next) return this.getPublic()
      settings.publicBaseUrl = next
      persist()
      return this.getPublic()
    },
  }
}
