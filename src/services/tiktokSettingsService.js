/**
 * Singleton TikTok app credentials for the lab (Login Kit client key/secret).
 */

/**
 * @param {object} deps
 * @param {import('@prisma/client').PrismaClient} deps.prisma
 * @param {{ encrypt: Function, decrypt: Function }} deps.crypto
 */
export function createTikTokSettingsService(deps) {
  const { prisma, crypto } = deps

  function encryptSecret(plaintext) {
    const value = String(plaintext || '')
    if (!value) return { enc: '', iv: '', tag: '' }
    const parts = crypto.encrypt(value)
    return { enc: parts.ciphertext, iv: parts.iv, tag: parts.tag }
  }

  function decryptSecret(enc, iv, tag) {
    if (!enc || !iv || !tag) return ''
    try {
      return crypto.decrypt({ ciphertext: enc, iv, tag })
    } catch (err) {
      console.warn('[tiktok-settings] decrypt failed', err instanceof Error ? err.message : err)
      return ''
    }
  }

  async function ensureRow() {
    const existing = await prisma.tikTokAppConfig.findUnique({ where: { id: 'default' } })
    if (existing) return existing
    const fromEnvKey = String(process.env.TIKTOK_CLIENT_KEY || '').trim()
    const fromEnvSecret = String(process.env.TIKTOK_CLIENT_SECRET || '').trim()
    const secret = encryptSecret(fromEnvSecret)
    return prisma.tikTokAppConfig.create({
      data: {
        id: 'default',
        clientKey: fromEnvKey,
        clientSecretEnc: secret.enc,
        clientSecretIv: secret.iv,
        clientSecretTag: secret.tag,
        redirectUri: String(process.env.TIKTOK_REDIRECT_URI || '').trim(),
        frontendOrigin: String(process.env.LAB_FRONTEND_ORIGIN || '').trim().replace(/\/$/, ''),
        scopes: String(process.env.TIKTOK_SCOPES || 'user.info.basic,user.info.profile').trim(),
        messagingScopes: String(
          process.env.TIKTOK_MESSAGING_SCOPES ||
            'user.info.basic,user.info.profile,user.account.type,message.list.read,message.list.send,message.list.manage',
        ).trim(),
        messagingAuthUrl: String(process.env.TIKTOK_MESSAGING_AUTH_URL || '').trim(),
        sandboxMode: String(process.env.TIKTOK_SANDBOX_MODE || '1').trim() !== '0',
        notes: '',
      },
    })
  }

  function normalizeOrigin(raw) {
    const value = String(raw || '').trim().replace(/\/$/, '')
    if (!value) return ''
    try {
      const u = new URL(value)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
      return u.origin
    } catch {
      return ''
    }
  }

  async function get() {
    const row = await ensureRow()
    return {
      clientKey: row.clientKey || '',
      clientSecret: decryptSecret(row.clientSecretEnc, row.clientSecretIv, row.clientSecretTag),
      redirectUri: row.redirectUri || '',
      frontendOrigin: normalizeOrigin(row.frontendOrigin || process.env.LAB_FRONTEND_ORIGIN || ''),
      scopes: row.scopes || 'user.info.basic,user.info.profile',
      messagingScopes:
        row.messagingScopes ||
        'user.info.basic,user.info.profile,user.account.type,message.list.read,message.list.send,message.list.manage',
      messagingAuthUrl: row.messagingAuthUrl || '',
      sandboxMode: row.sandboxMode !== false,
      notes: row.notes || '',
      updatedAt: row.updatedAt?.toISOString?.() || null,
    }
  }

  function maskSecret(secret) {
    if (!secret) return null
    if (secret.length <= 8) return '••••••••'
    return `${secret.slice(0, 4)}…${secret.slice(-4)}`
  }

  async function getPublic() {
    const s = await get()
    return {
      clientKey: s.clientKey,
      hasClientSecret: Boolean(s.clientSecret),
      clientSecretMasked: maskSecret(s.clientSecret),
      redirectUri: s.redirectUri,
      frontendOrigin: s.frontendOrigin,
      scopes: s.scopes,
      messagingScopes: s.messagingScopes,
      messagingAuthUrl: s.messagingAuthUrl,
      sandboxMode: s.sandboxMode,
      notes: s.notes,
      updatedAt: s.updatedAt,
    }
  }

  /**
   * @param {Record<string, unknown>} body
   */
  async function update(body = {}) {
    const current = await get()
    const nextKey =
      typeof body.clientKey === 'string' ? String(body.clientKey).trim() : current.clientKey
    let nextSecret = current.clientSecret
    if (typeof body.clientSecret === 'string' && body.clientSecret.trim()) {
      nextSecret = body.clientSecret.trim()
    }
    if (body.clearClientSecret === true) nextSecret = ''
    const nextRedirect =
      typeof body.redirectUri === 'string' ? String(body.redirectUri).trim() : current.redirectUri
    const nextFrontendOrigin =
      typeof body.frontendOrigin === 'string'
        ? normalizeOrigin(body.frontendOrigin)
        : current.frontendOrigin
    const nextScopes =
      typeof body.scopes === 'string' && body.scopes.trim()
        ? String(body.scopes).trim()
        : current.scopes
    const nextMessagingScopes =
      typeof body.messagingScopes === 'string' && body.messagingScopes.trim()
        ? String(body.messagingScopes).trim()
        : current.messagingScopes
    const nextMessagingAuthUrl =
      typeof body.messagingAuthUrl === 'string'
        ? String(body.messagingAuthUrl).trim()
        : current.messagingAuthUrl
    const nextNotes = typeof body.notes === 'string' ? String(body.notes) : current.notes
    const nextSandbox =
      typeof body.sandboxMode === 'boolean' ? body.sandboxMode : current.sandboxMode

    const secret = encryptSecret(nextSecret)
    await prisma.tikTokAppConfig.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        clientKey: nextKey,
        clientSecretEnc: secret.enc,
        clientSecretIv: secret.iv,
        clientSecretTag: secret.tag,
        redirectUri: nextRedirect,
        frontendOrigin: nextFrontendOrigin,
        scopes: nextScopes,
        messagingScopes: nextMessagingScopes,
        messagingAuthUrl: nextMessagingAuthUrl,
        sandboxMode: nextSandbox,
        notes: nextNotes,
      },
      update: {
        clientKey: nextKey,
        clientSecretEnc: secret.enc,
        clientSecretIv: secret.iv,
        clientSecretTag: secret.tag,
        redirectUri: nextRedirect,
        frontendOrigin: nextFrontendOrigin,
        scopes: nextScopes,
        messagingScopes: nextMessagingScopes,
        messagingAuthUrl: nextMessagingAuthUrl,
        sandboxMode: nextSandbox,
        notes: nextNotes,
      },
    })
    return getPublic()
  }

  return { ensureRow, get, getPublic, update }
}
