/**
 * Inworld STT for WhatsApp voice notes.
 * Converts inbound audio → LINEAR16 WAV @ 16 kHz → Inworld /stt/v1/transcribe.
 * Mirrors Experiments/chatgpt-chat/src/stt.ts (server-side).
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { inworldAuthHeaders, normalizeInworldApiKey } from './inworldAuth.js'
import { isSupportedAudioMimeType } from './voiceTranscription.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TMP_DIR = path.join(__dirname, 'data', 'tmp-audio')

export const INWORLD_STT_URL =
  String(process.env.INWORLD_STT_URL || 'https://api.inworld.ai/stt/v1/transcribe').trim()
export const INWORLD_STT_MODEL = 'inworld/inworld-stt-1'
export const INWORLD_STT_SAMPLE_RATE = 16000

const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024

function extensionForMime(mimeType) {
  const mime = String(mimeType || '').toLowerCase()
  if (mime.includes('ogg') || mime.includes('opus')) return 'ogg'
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3'
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a'
  if (mime.includes('wav')) return 'wav'
  if (mime.includes('webm')) return 'webm'
  return 'ogg'
}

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
 * @param {Buffer} buffer
 * @param {string} mimeType
 * @param {number} timeoutMs
 * @returns {Promise<{ ok: true, base64: string } | { ok: false, error: string, code?: string }>}
 */
async function toLinear16Base64(buffer, mimeType, timeoutMs) {
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true })
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const inExt = extensionForMime(mimeType)
  const inPath = path.join(TMP_DIR, `stt_in_${id}.${inExt}`)
  const outPath = path.join(TMP_DIR, `stt_out_${id}.wav`)

  try {
    fs.writeFileSync(inPath, buffer)
    await runCommand(
      'ffmpeg',
      [
        '-y',
        '-i',
        inPath,
        '-ac',
        '1',
        '-ar',
        String(INWORLD_STT_SAMPLE_RATE),
        '-sample_fmt',
        's16',
        '-c:a',
        'pcm_s16le',
        outPath,
      ],
      timeoutMs,
    )
    const wav = fs.readFileSync(outPath)
    if (wav.byteLength < 44) {
      return { ok: false, error: 'ffmpeg produced empty WAV', code: 'CONVERT_EMPTY' }
    }
    return { ok: true, base64: wav.toString('base64') }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      code: 'CONVERT_FAILED',
    }
  } finally {
    for (const p of [inPath, outPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p)
      } catch {
        // ignore
      }
    }
  }
}

/**
 * @param {object} opts
 * @param {Buffer} opts.buffer
 * @param {string} [opts.mimeType]
 * @param {string} opts.apiKey
 * @param {string} [opts.model]
 * @param {number} [opts.timeoutMs]
 * @param {number} [opts.maxBytes]
 * @returns {Promise<{ ok: true, text: string, model: string, durationMs: number, provider: string } | { ok: false, error: string, code?: string, status?: number }>}
 */
export async function transcribeAudioWithInworld(opts) {
  const apiKey = normalizeInworldApiKey(opts.apiKey)
  const model =
    String(opts.model || process.env.INWORLD_STT_MODEL || INWORLD_STT_MODEL).trim() ||
    INWORLD_STT_MODEL
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : DEFAULT_MAX_BYTES
  const buffer = opts.buffer
  const mimeType = String(opts.mimeType || 'audio/ogg').split(';')[0].trim() || 'audio/ogg'

  if (!apiKey) {
    return {
      ok: false,
      error: 'INWORLD_API_KEY is not configured for voice transcription',
      code: 'INWORLD_NOT_CONFIGURED',
    }
  }
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    return { ok: false, error: 'Audio buffer is empty', code: 'EMPTY_AUDIO' }
  }
  if (buffer.byteLength > maxBytes) {
    return {
      ok: false,
      error: `Audio file too large (${buffer.byteLength} bytes; max ${maxBytes})`,
      code: 'MEDIA_TOO_LARGE',
    }
  }
  if (!isSupportedAudioMimeType(mimeType)) {
    return {
      ok: false,
      error: `Unsupported audio format: ${mimeType}`,
      code: 'UNSUPPORTED_FORMAT',
    }
  }

  const started = Date.now()
  const converted = await toLinear16Base64(buffer, mimeType, timeoutMs)
  if (!converted.ok) return converted

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(INWORLD_STT_URL, {
      method: 'POST',
      headers: inworldAuthHeaders(apiKey),
      body: JSON.stringify({
        transcribeConfig: {
          modelId: model,
          audioEncoding: 'LINEAR16',
          sampleRateHertz: INWORLD_STT_SAMPLE_RATE,
        },
        audioData: { content: converted.base64 },
      }),
      signal: controller.signal,
    })

    const raw = await response.text()
    let body = null
    try {
      body = raw ? JSON.parse(raw) : null
    } catch {
      body = { raw }
    }

    if (!response.ok) {
      const message =
        body?.error?.message ||
        body?.message ||
        `Inworld STT failed (${response.status})`
      return {
        ok: false,
        error: message,
        code: response.status === 401 ? 'INWORLD_AUTH' : 'INWORLD_STT_FAILED',
        status: response.status,
      }
    }

    const text = String(
      body?.transcription?.transcript || body?.transcript || '',
    ).trim()
    if (!text) {
      return { ok: false, error: 'Inworld STT returned empty text', code: 'EMPTY_TRANSCRIPTION' }
    }

    return {
      ok: true,
      text,
      model,
      durationMs: Date.now() - started,
      provider: 'inworld',
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, error: 'Inworld STT timed out', code: 'TIMEOUT' }
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      code: 'INWORLD_STT_ERROR',
    }
  } finally {
    clearTimeout(timer)
  }
}
