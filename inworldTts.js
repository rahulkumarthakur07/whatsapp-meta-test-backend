/**
 * Inworld TTS → MP3 stream (NDJSON) → OGG/Opus for WhatsApp voice notes.
 * Mirrors Experiments/chatgpt-chat/src/tts.ts (server-side).
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { inworldAuthHeaders, normalizeInworldApiKey } from './inworldAuth.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TMP_DIR = path.join(__dirname, 'data', 'tmp-audio')

export const INWORLD_TTS_URL =
  String(process.env.INWORLD_TTS_URL || 'https://api.inworld.ai/tts/v1/voice:stream').trim()
/** Same default as Experiments/chatgpt-chat/src/tts.ts */
export const INWORLD_TTS_DEFAULT_MODEL = 'inworld-tts-2'
export const INWORLD_TTS_DEFAULT_VOICE = 'Ishita'
/** Common Portal voice ids (free-text still allowed in settings). */
export const INWORLD_TTS_VOICES = [
  'Ishita',
  'Ashley',
  'Sarah',
  'Dennis',
  'Mark',
  'Olivia',
  'Alex',
]

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_CHARS = 2500

function runCommand(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${cmd} timed out`))
    }, timeoutMs)
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(true)
      else reject(new Error(`${cmd} failed (${code}): ${stderr.slice(-400)}`))
    })
  })
}

/**
 * @param {Buffer} mp3Buffer
 * @param {number} [timeoutMs]
 */
async function mp3ToOggOpus(mp3Buffer, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (!Buffer.isBuffer(mp3Buffer) || mp3Buffer.byteLength < 100) {
    return { ok: false, error: 'Invalid MP3 buffer', code: 'INVALID_MP3' }
  }
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true })
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const mp3Path = path.join(TMP_DIR, `inworld_${id}.mp3`)
  const oggPath = path.join(TMP_DIR, `inworld_${id}.ogg`)
  try {
    fs.writeFileSync(mp3Path, mp3Buffer)
    await runCommand(
      'ffmpeg',
      [
        '-y',
        '-i',
        mp3Path,
        '-ac',
        '1',
        '-c:a',
        'libopus',
        '-b:a',
        '32k',
        '-application',
        'voip',
        oggPath,
      ],
      timeoutMs,
    )
    const buffer = fs.readFileSync(oggPath)
    if (!buffer.byteLength) {
      return { ok: false, error: 'ffmpeg produced empty OGG', code: 'CONVERT_EMPTY' }
    }
    return { ok: true, buffer, mimeType: 'audio/ogg', filename: 'reply.ogg' }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      code: 'CONVERT_FAILED',
    }
  } finally {
    for (const p of [mp3Path, oggPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p)
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Parse NDJSON TTS stream into concatenated MP3 bytes.
 * @param {ReadableStream<Uint8Array>} body
 */
async function collectMp3FromNdjsonStream(body) {
  const chunks = []
  const decoder = new TextDecoder()
  let pending = ''

  const handleLine = (line) => {
    if (!line.trim()) return
    const message = JSON.parse(line)
    if (message?.error) {
      throw new Error(message.error.message || 'Inworld TTS synthesis failed')
    }
    const b64 = message?.result?.audioContent
    if (!b64) return
    chunks.push(Buffer.from(b64, 'base64'))
  }

  const reader = body.getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    pending += decoder.decode(value, { stream: true })
    let newline = pending.indexOf('\n')
    while (newline !== -1) {
      handleLine(pending.slice(0, newline))
      pending = pending.slice(newline + 1)
      newline = pending.indexOf('\n')
    }
  }
  handleLine(pending + decoder.decode())

  if (!chunks.length) {
    throw new Error('Inworld TTS returned no audio')
  }
  return Buffer.concat(chunks)
}

/**
 * @param {object} opts
 * @param {string} opts.text
 * @param {string} opts.apiKey
 * @param {string} [opts.voiceId]
 * @param {string} [opts.modelId]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ ok: true, buffer: Buffer, mimeType: string, filename: string, model: string, voice: string, chunks: number, durationMs: number, provider: string } | { ok: false, error: string, code?: string, status?: number }>}
 */
export async function synthesizeSpeechWithInworld(opts) {
  const apiKey = normalizeInworldApiKey(opts.apiKey)
  const voiceId =
    String(opts.voiceId || process.env.INWORLD_TTS_VOICE || INWORLD_TTS_DEFAULT_VOICE).trim() ||
    INWORLD_TTS_DEFAULT_VOICE
  const modelId =
    String(opts.modelId || process.env.INWORLD_TTS_MODEL || INWORLD_TTS_DEFAULT_MODEL).trim() ||
    INWORLD_TTS_DEFAULT_MODEL
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS
  let text = String(opts.text || '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!apiKey) {
    return { ok: false, error: 'INWORLD_API_KEY is not configured for TTS', code: 'INWORLD_NOT_CONFIGURED' }
  }
  if (!text) {
    return { ok: false, error: 'Empty text for Inworld TTS', code: 'EMPTY_TEXT' }
  }
  if (text.length > MAX_CHARS) {
    text = `${text.slice(0, MAX_CHARS - 1)}…`
  }

  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(INWORLD_TTS_URL, {
      method: 'POST',
      headers: inworldAuthHeaders(apiKey),
      body: JSON.stringify({
        text,
        voiceId,
        modelId,
        audioConfig: {
          audioEncoding: 'MP3',
          speakingRate: 1,
          sampleRateHertz: 48000,
        },
        deliveryMode: 'BALANCED',
      }),
      signal: controller.signal,
    })

    if (!response.ok) {
      const raw = await response.text().catch(() => '')
      let message = `Inworld TTS failed (${response.status})`
      try {
        const parsed = JSON.parse(raw)
        message = parsed?.error?.message || parsed?.message || message
      } catch {
        if (raw) message = raw.slice(0, 280)
      }
      return {
        ok: false,
        error: message,
        code: response.status === 401 ? 'INWORLD_AUTH' : 'INWORLD_TTS_FAILED',
        status: response.status,
      }
    }

    if (!response.body) {
      return { ok: false, error: 'Inworld TTS response had no body', code: 'EMPTY_BODY' }
    }

    const mp3 = await collectMp3FromNdjsonStream(response.body)
    const converted = await mp3ToOggOpus(mp3, timeoutMs)
    if (converted.ok) {
      return {
        ok: true,
        buffer: converted.buffer,
        mimeType: converted.mimeType,
        filename: converted.filename || 'reply.ogg',
        model: modelId,
        voice: voiceId,
        chunks: 1,
        durationMs: Date.now() - started,
        provider: 'inworld',
      }
    }

    // WhatsApp accepts MP3 if opus convert fails
    return {
      ok: true,
      buffer: mp3,
      mimeType: 'audio/mpeg',
      filename: 'reply.mp3',
      model: modelId,
      voice: voiceId,
      chunks: 1,
      durationMs: Date.now() - started,
      provider: 'inworld',
      convertWarning: converted.error || null,
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, error: 'Inworld TTS timed out', code: 'TIMEOUT' }
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      code: 'INWORLD_TTS_ERROR',
    }
  } finally {
    clearTimeout(timer)
  }
}
