/**
 * AES-256-GCM encryption for WhatsApp access tokens at rest.
 * Key: WHATSAPP_TOKEN_ENCRYPTION_KEY (64 hex chars = 32 bytes) or auto-file in data/.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const ALGO = 'aes-256-gcm'

/**
 * @param {string} dataDir
 */
export function createTokenEncryption(dataDir) {
  const keyPath = path.join(dataDir, 'whatsapp-token.key')

  function loadOrCreateKey() {
    const fromEnv = String(process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY || '').trim()
    if (/^[0-9a-fA-F]{64}$/.test(fromEnv)) {
      return Buffer.from(fromEnv, 'hex')
    }
    if (fs.existsSync(keyPath)) {
      const raw = fs.readFileSync(keyPath, 'utf8').trim()
      if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex')
    }
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })
    const key = crypto.randomBytes(32)
    fs.writeFileSync(keyPath, key.toString('hex'), { mode: 0o600 })
    console.warn('[crypto] created data/whatsapp-token.key (gitignored) — set WHATSAPP_TOKEN_ENCRYPTION_KEY in production')
    return key
  }

  const key = loadOrCreateKey()

  /**
   * @param {string} plaintext
   */
  function encrypt(plaintext) {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv(ALGO, key, iv)
    const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      ciphertext: enc.toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
    }
  }

  /**
   * @param {{ ciphertext: string, iv: string, tag: string }} parts
   */
  function decrypt(parts) {
    const decipher = crypto.createDecipheriv(
      ALGO,
      key,
      Buffer.from(parts.iv, 'base64'),
    )
    decipher.setAuthTag(Buffer.from(parts.tag, 'base64'))
    const out = Buffer.concat([
      decipher.update(Buffer.from(parts.ciphertext, 'base64')),
      decipher.final(),
    ])
    return out.toString('utf8')
  }

  function maskToken(token) {
    if (!token) return null
    if (token.length <= 8) return '••••••••'
    return `${'•'.repeat(Math.min(24, token.length - 4))}${token.slice(-4)}`
  }

  return { encrypt, decrypt, maskToken }
}
