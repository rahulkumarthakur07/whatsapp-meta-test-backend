/**
 * Inworld Portal credential helpers (Basic auth).
 * Same rules as Experiments/chatgpt-chat: full Base64 credential, no Bearer prefix.
 */

export function normalizeInworldApiKey(raw) {
  let key = String(raw || '')
    .trim()
    .replace(/^["']|["']$/g, '')
  key = key.replace(/^(Basic|Bearer)\s+/i, '').trim()
  return key
}

/**
 * @param {string} apiKey
 * @returns {Record<string, string>}
 */
export function inworldAuthHeaders(apiKey) {
  const key = normalizeInworldApiKey(apiKey)
  return {
    Authorization: `Basic ${key}`,
    'Content-Type': 'application/json',
  }
}

export function maskInworldKey(raw) {
  const k = normalizeInworldApiKey(raw)
  if (!k) return null
  if (k.length <= 8) return '••••'
  return `${k.slice(0, 4)}…${k.slice(-4)}`
}
