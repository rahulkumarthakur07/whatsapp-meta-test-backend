/**
 * WhatsApp-only multi-business Cloud Lab backend.
 * - Many shops connect via Embedded Signup OAuth (or lab manual token)
 * - AI chat + TTS: Inworld only
 * - STT: Groq Whisper only
 */

import cors from 'cors'
import dotenv from 'dotenv'
import express from 'express'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { clearAiActivity, listAiActivity } from './aiActivityLog.js'
import { createActivityPipeline } from './aiPipeline.js'
import { prepareTextForSpeech, VOICE_REPLY_STYLE_RULES } from './speechStyle.js'
import {
  claimsBookingConfirmed,
  INWORLD_CHAT_DEFAULT_MODEL,
  inworldReplyWithTools,
  isBookingIntent,
  looksLikeEmailAndName,
  looksLikeOtpCode,
  usedBookingApis,
  verifyOtpSucceeded,
} from './aiReplyEngine.js'
import { maskInworldKey, normalizeInworldApiKey } from './inworldAuth.js'
import {
  INWORLD_TTS_DEFAULT_MODEL,
  INWORLD_TTS_DEFAULT_VOICE,
  INWORLD_TTS_VOICES,
  synthesizeSpeechWithInworld,
} from './inworldTts.js'
import { DEFAULT_SLOTANI_KNOWLEDGE } from './slotaniKnowledge.js'
import { getWizard, publicWizardView, runWithBookingPhone, wizardIsActive } from './guestBookingWizard.js'
import {
  BOOKING_FLOW_GUIDE,
  bookingStatePromptBlock,
} from './bookingFlowGuide.js'
import { getSlotaniApiConfig, listSlotaniToolNames } from './slotaniPublicApi.js'
import { downloadWhatsAppMedia, uploadWhatsAppMedia } from './whatsappMedia.js'
import {
  GROQ_WHISPER_DEFAULT_MODEL,
  VOICE_FALLBACK_REPLY,
  transcribeAudioWithGroq,
} from './voiceTranscription.js'
import { getChatAudioClip, storeChatAudioClip } from './chatAudioStore.js'
import {
  createPlaygroundSettingsStore,
  normalizeEmbeddedSignupConfigId,
} from './playgroundSettings.js'
import { createBusinessStore } from './businessStore.js'
import { createTokenEncryption } from './src/crypto/tokenEncryption.js'
import { getPrisma } from './src/db/prisma.js'
import {
  exchangeEmbeddedSignupCode,
  fetchPhoneDetails,
  registerPhoneNumber,
  subscribeWabaApps,
  verifyMetaAppCredentials,
} from './whatsappOauth.js'
import {
  detectPublicBaseFromRequest,
  getRequestPublicBaseUrl,
  isFrontendOnlyOrigin,
  isLocalOrigin,
  normalizeOrigin,
  pickBestPublicBase,
  publicBaseContext,
  shouldAdoptPublicBase,
} from './publicBase.js'
import { bootstrapMultiTenant } from './src/bootstrapMultiTenant.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.join(__dirname, '.env') })
const DATA_DIR = path.join(__dirname, 'data')
const MEMORY_FILE = path.join(DATA_DIR, 'chat-memory.json')
const KNOWLEDGE_FILE = path.join(DATA_DIR, 'knowledge-document.txt')
const AUTO_REPLY_SETTINGS_FILE = path.join(DATA_DIR, 'auto-reply-settings.json')

const tokenCrypto = createTokenEncryption(DATA_DIR)
const prisma = getPrisma()
await prisma.$connect()
const playgroundSettings = createPlaygroundSettingsStore({
  prisma,
  crypto: tokenCrypto,
  dataDir: DATA_DIR,
})
await playgroundSettings.init()
const businessStore = createBusinessStore(DATA_DIR)

const app = express()
const PORT = Number(process.env.PORT || 3001)
const API_VERSION = String(process.env.WHATSAPP_API_VERSION || 'v22.0').replace(/^\/+|\/+$/g, '')
const VERIFY_TOKEN =
  String(process.env.WHATSAPP_VERIFY_TOKEN || 'mero_whatsapp_webhook_secret_2026').trim() ||
  'mero_whatsapp_webhook_secret_2026'

/** @type {string} */
let inworldApiKey = normalizeInworldApiKey(process.env.INWORLD_API_KEY || '')
/** @type {string} */
let inworldModel =
  String(process.env.INWORLD_MODEL || INWORLD_CHAT_DEFAULT_MODEL).trim() || INWORLD_CHAT_DEFAULT_MODEL
/** @type {string} */
let inworldVoiceId =
  String(process.env.INWORLD_TTS_VOICE || INWORLD_TTS_DEFAULT_VOICE).trim() || INWORLD_TTS_DEFAULT_VOICE
/** @type {string} */
let inworldTtsModel =
  String(process.env.INWORLD_TTS_MODEL || INWORLD_TTS_DEFAULT_MODEL).trim() || INWORLD_TTS_DEFAULT_MODEL
/** @type {string} */
let groqApiKey = String(process.env.GROQ_API_KEY || '').trim()
/** @type {'text' | 'voice' | 'both'} */
let responseMode = normalizeResponseMode(process.env.AUTO_REPLY_RESPONSE_MODE || 'text')
/** @type {string} */
let knowledgeDocument = ''

let webhookVerifiedAt = null
let messagesSent = 0
let messagesReceived = 0
let webhookPostsReceived = 0
/** @type {Array<object>} */
const events = []
const MAX_EVENTS = 400
/** @type {Set<import('express').Response>} */
const sseClients = new Set()
/** @type {Set<string>} */
const autoRepliedMessageIds = new Set()
const MAX_AUTO_REPLY_IDS = 1000
/** @type {Map<string, Array<{ role: 'user' | 'assistant', content: string, timestamp: string }>>} */
const chatHistories = new Map()
const MAX_HISTORY_MESSAGES = 60
let memorySaveTimer = null

function normalizeResponseMode(value) {
  const mode = String(value || 'text').trim().toLowerCase()
  if (mode === 'voice' || mode === 'both') return mode
  return 'text'
}

function nowIso() {
  return new Date().toISOString()
}

function makeId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

function maskToken(token) {
  if (!token) return null
  if (token.length <= 8) return '••••••••'
  return `${'•'.repeat(Math.min(24, token.length - 4))}${token.slice(-4)}`
}

function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '')
}

function memoryKey(businessId, phone) {
  return `${String(businessId || 'lab')}:${normalizePhone(phone)}`
}

function loadKnowledgeDocument() {
  try {
    if (fs.existsSync(KNOWLEDGE_FILE)) {
      const fromDisk = fs.readFileSync(KNOWLEDGE_FILE, 'utf8').trim()
      if (fromDisk) return fromDisk
    }
  } catch {
    // ignore
  }
  return String(process.env.KNOWLEDGE_DOCUMENT || '').trim() || DEFAULT_SLOTANI_KNOWLEDGE
}

function persistKnowledgeDocument(text) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(KNOWLEDGE_FILE, String(text || ''), 'utf8')
  } catch (err) {
    console.warn('[knowledge] save failed', err instanceof Error ? err.message : err)
  }
}

function loadAutoReplySettings() {
  try {
    if (!fs.existsSync(AUTO_REPLY_SETTINGS_FILE)) return null
    const raw = JSON.parse(fs.readFileSync(AUTO_REPLY_SETTINGS_FILE, 'utf8'))
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

function persistAutoReplySettings() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(
      AUTO_REPLY_SETTINGS_FILE,
      JSON.stringify(
        {
          aiProvider: 'inworld',
          sttProvider: 'groq',
          ttsProvider: 'inworld',
          inworldModel,
          inworldVoiceId,
          inworldTtsModel,
          responseMode,
        },
        null,
        2,
      ),
      'utf8',
    )
  } catch (err) {
    console.warn('[auto-reply] settings save failed', err instanceof Error ? err.message : err)
  }
}

{
  // Prefer DB platform settings (survives Render redeploys); fall back to files/env.
  const db = playgroundSettings.get()
  if (db.knowledgeDocument) knowledgeDocument = db.knowledgeDocument
  else {
    knowledgeDocument = loadKnowledgeDocument()
    if (!fs.existsSync(KNOWLEDGE_FILE)) persistKnowledgeDocument(knowledgeDocument)
  }
  if (db.inworldApiKey) inworldApiKey = normalizeInworldApiKey(db.inworldApiKey)
  if (db.groqApiKey) groqApiKey = String(db.groqApiKey).trim()
  if (db.inworldModel) inworldModel = db.inworldModel
  if (db.inworldVoiceId) inworldVoiceId = db.inworldVoiceId
  if (db.inworldTtsModel) inworldTtsModel = db.inworldTtsModel
  if (db.responseMode) responseMode = normalizeResponseMode(db.responseMode)
}
{
  const saved = loadAutoReplySettings()
  if (saved && !playgroundSettings.get().inworldModel) {
    if (typeof saved.inworldModel === 'string' && saved.inworldModel.trim()) {
      inworldModel = saved.inworldModel.trim()
    }
    if (typeof saved.inworldVoiceId === 'string' && saved.inworldVoiceId.trim()) {
      inworldVoiceId = saved.inworldVoiceId.trim()
    }
    if (typeof saved.inworldTtsModel === 'string' && saved.inworldTtsModel.trim()) {
      inworldTtsModel = saved.inworldTtsModel.trim()
    }
    if (typeof saved.responseMode === 'string') {
      responseMode = normalizeResponseMode(saved.responseMode)
    }
  }
}

function loadChatHistoriesFromDisk() {
  try {
    if (!fs.existsSync(MEMORY_FILE)) return
    const raw = JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8'))
    const map = raw?.histories && typeof raw.histories === 'object' ? raw.histories : raw
    if (!map || typeof map !== 'object') return
    for (const [key, list] of Object.entries(map)) {
      if (!Array.isArray(list)) continue
      chatHistories.set(
        key,
        list
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-MAX_HISTORY_MESSAGES)
          .map((m) => ({
            role: m.role,
            content: m.content,
            timestamp: m.timestamp || nowIso(),
          })),
      )
    }
    console.log(`[memory] loaded ${chatHistories.size} conversation(s) from disk`)
  } catch (err) {
    console.warn('[memory] load failed', err instanceof Error ? err.message : err)
  }
}

function persistChatHistoriesNow() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
    const histories = Object.fromEntries(chatHistories.entries())
    fs.writeFileSync(MEMORY_FILE, JSON.stringify({ histories, updatedAt: nowIso() }, null, 2), 'utf8')
  } catch (err) {
    console.warn('[memory] save failed', err instanceof Error ? err.message : err)
  }
}

function scheduleMemorySave() {
  if (memorySaveTimer) clearTimeout(memorySaveTimer)
  memorySaveTimer = setTimeout(() => {
    memorySaveTimer = null
    persistChatHistoriesNow()
  }, 400)
}

loadChatHistoriesFromDisk()

app.set('trust proxy', true)
app.use(
  cors({
    origin: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // Browser preflight after login includes Authorization - must be allowlisted
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Lab-Public-Origin',
      'Accept',
    ],
  }),
)
app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      req.rawBody = Buffer.from(buf)
    },
  }),
)
app.use(express.urlencoded({ extended: true }))

let rememberedPublicBase = playgroundSettings.get().publicBaseUrl || ''

function rememberPublicBase(url) {
  const next = normalizeOrigin(url)
  if (!next) return
  // Never persist the frontend (yetiwize.com) as the webhook public base.
  if (isFrontendOnlyOrigin(next)) return
  if (!shouldAdoptPublicBase(rememberedPublicBase, next)) return
  rememberedPublicBase = next
  if (!isLocalOrigin(next)) playgroundSettings.setPublicBaseUrl(next)
}

app.use((req, res, next) => {
  const detected = detectPublicBaseFromRequest(req)
  if (detected) rememberPublicBase(detected)
  const publicBaseUrl =
    pickBestPublicBase(
      detected,
      playgroundSettings.get().publicBaseUrl,
      rememberedPublicBase || process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`,
    ) || `http://localhost:${PORT}`
  req.publicBaseUrl = publicBaseUrl
  publicBaseContext.run({ publicBaseUrl }, next)
})

function getPublicBase() {
  return (
    pickBestPublicBase(
      getRequestPublicBaseUrl(''),
      playgroundSettings.get().publicBaseUrl,
      rememberedPublicBase || process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`,
    ) || `http://localhost:${PORT}`
  )
}

function pushEvent(partial) {
  const event = {
    id: makeId('evt'),
    type: partial.type,
    timestamp: partial.timestamp || nowIso(),
    sender: partial.sender ?? null,
    recipient: partial.recipient ?? null,
    messageId: partial.messageId ?? null,
    status: partial.status ?? null,
    messageText: partial.messageText ?? null,
    messageType: partial.messageType ?? null,
    direction: partial.direction ?? null,
    transcriptionStatus: partial.transcriptionStatus ?? null,
    audioClipId: partial.audioClipId ?? null,
    businessId: partial.businessId ?? null,
    payload: partial.payload ?? null,
  }
  events.unshift(event)
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS
  broadcastSse({ kind: 'event', event })
  return event
}

function updateEvent(eventId, patch) {
  const idx = events.findIndex((e) => e.id === eventId)
  if (idx < 0) return null
  const next = {
    ...events[idx],
    ...patch,
    id: events[idx].id,
    payload:
      patch.payload && typeof patch.payload === 'object' && !Array.isArray(patch.payload)
        ? {
            ...(events[idx].payload && typeof events[idx].payload === 'object'
              ? events[idx].payload
              : {}),
            ...patch.payload,
          }
        : patch.payload !== undefined
          ? patch.payload
          : events[idx].payload,
  }
  events[idx] = next
  broadcastSse({ kind: 'event_update', event: next })
  return next
}

function broadcastSse(data) {
  const payload = `data: ${JSON.stringify(data)}\n\n`
  for (const client of sseClients) {
    try {
      client.write(payload)
    } catch {
      sseClients.delete(client)
    }
  }
}

function publishAiActivity(activity) {
  broadcastSse({ kind: 'ai_activity', activity })
}

function markProcessedMessageId(messageId) {
  if (!messageId) return false
  if (autoRepliedMessageIds.has(messageId)) return true
  autoRepliedMessageIds.add(messageId)
  if (autoRepliedMessageIds.size > MAX_AUTO_REPLY_IDS) {
    const first = autoRepliedMessageIds.values().next().value
    autoRepliedMessageIds.delete(first)
  }
  return false
}

function appendChatHistory(businessId, phone, role, content) {
  const key = memoryKey(businessId, phone)
  const list = chatHistories.get(key) || []
  list.push({ role, content: String(content || ''), timestamp: nowIso() })
  while (list.length > MAX_HISTORY_MESSAGES) list.shift()
  chatHistories.set(key, list)
  scheduleMemorySave()
}

function getChatHistory(businessId, phone) {
  return [...(chatHistories.get(memoryKey(businessId, phone)) || [])]
}

function clearChatHistory(businessId, phone) {
  const key = memoryKey(businessId, phone)
  const existed = chatHistories.delete(key)
  scheduleMemorySave()
  return existed
}

function safeConfig() {
  const pg = playgroundSettings.getPublic()
  const base = getPublicBase()
  return {
    apiVersion: API_VERSION,
    verifyToken: VERIFY_TOKEN,
    publicBaseUrl: base,
    callbackUrl: `${base}/api/webhooks/whatsapp`,
    callbackUrlLegacy: `${base}/webhooks/whatsapp`,
    webhookVerifiedAt,
    messagesSent,
    messagesReceived,
    webhookPostsReceived,
    businessCount: businessStore.count(),
    connectedBusinessCount: businessStore.connectedCount(),
    businesses: businessStore.list(),
    aiProvider: 'inworld',
    sttProvider: 'groq',
    ttsProvider: 'inworld',
    hasInworldApiKey: Boolean(inworldApiKey),
    inworldApiKeyMasked: maskInworldKey(inworldApiKey),
    inworldModel,
    inworldVoiceId,
    inworldTtsModel,
    inworldTtsVoices: INWORLD_TTS_VOICES,
    hasGroqApiKey: Boolean(groqApiKey),
    groqApiKeyMasked: maskToken(groqApiKey),
    groqWhisperModel: process.env.GROQ_WHISPER_MODEL || GROQ_WHISPER_DEFAULT_MODEL,
    voiceTranscriptionReady: Boolean(groqApiKey),
    voiceReplyReady: Boolean(inworldApiKey),
    responseMode,
    knowledgeDocument,
    knowledgeDocumentChars: knowledgeDocument.length,
    autoReplyReady: Boolean(inworldApiKey && knowledgeDocument.trim()),
    conversationCount: chatHistories.size,
    memoryMessagesTotal: [...chatHistories.values()].reduce((sum, list) => sum + list.length, 0),
    memoryPersisted: true,
    memoryMaxMessagesPerChat: MAX_HISTORY_MESSAGES,
    slotaniApiBase: getSlotaniApiConfig().base,
    slotaniCfAccessConfigured: Boolean(
      getSlotaniApiConfig().cfClientId && getSlotaniApiConfig().cfClientSecret,
    ),
    slotaniToolsEnabled: true,
    playground: pg,
    metaAppId: pg.metaAppId,
    hasMetaAppSecret: pg.hasMetaAppSecret,
    embeddedSignupConfigId: pg.embeddedSignupConfigId,
    facebookSdkAppId: pg.metaAppId,
  }
}

async function metaFetchForBusiness(business, pathname, options = {}) {
  const token = business?.whatsapp?.accessToken
  if (!token) return { ok: false, status: 0, body: { error: { message: 'Business has no WhatsApp token' } } }
  const url = `https://graph.facebook.com/${API_VERSION}${pathname}`
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  })
  const body = await response.json().catch(() => ({}))
  return { ok: response.ok, status: response.status, body }
}

function pushLabLocalOutgoing(businessId, recipient, body, source, options = {}) {
  messagesSent += 1
  if (!options.skipHistory) {
    appendChatHistory(businessId, recipient, 'assistant', body)
  }
  const messageId = `lab_local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  pushEvent({
    type: 'outgoing_message',
    sender: options.phoneNumberId || 'lab_local',
    recipient,
    messageId,
    messageText: body,
    messageType: options.messageType || 'text',
    direction: 'outgoing',
    status: 'lab_local',
    businessId,
    audioClipId: options.audioClipId || null,
    payload: {
      source,
      labLocal: true,
      businessId,
      note: 'Shown in lab Chat only (not sent to Meta)',
      ...(options.ttsMeta ? { tts: options.ttsMeta } : {}),
    },
  })
  return { ok: true, messageId, labLocal: true }
}

async function sendWhatsAppText(business, to, text, source = 'api', options = {}) {
  const recipient = normalizePhone(to)
  const body = String(text || '').trim()
  if (!recipient) return { ok: false, error: 'Recipient required' }
  if (!body) return { ok: false, error: 'Message text required' }
  const businessId = business?.id || 'lab'

  if (!business?.whatsapp?.accessToken || !business?.whatsapp?.phoneNumberId) {
    if (options.labLocalFallback) {
      return pushLabLocalOutgoing(businessId, recipient, body, source, {
        skipHistory: options.skipHistory,
        phoneNumberId: business?.whatsapp?.phoneNumberId,
      })
    }
    return { ok: false, error: 'Business WhatsApp is not connected' }
  }

  const payload = {
    messaging_product: 'whatsapp',
    to: recipient,
    type: 'text',
    text: { preview_url: false, body },
  }
  const result = await metaFetchForBusiness(
    business,
    `/${business.whatsapp.phoneNumberId}/messages`,
    { method: 'POST', body: JSON.stringify(payload) },
  )
  if (!result.ok) {
    pushEvent({
      type: 'api_error',
      recipient,
      direction: 'outgoing',
      messageText: body,
      businessId,
      payload: { request: payload, response: result.body, source },
    })
    return { ok: false, error: result.body?.error?.message || 'Send failed', meta: result.body }
  }
  const messageId = result.body?.messages?.[0]?.id || null
  messagesSent += 1
  if (!options.skipHistory) appendChatHistory(businessId, recipient, 'assistant', body)
  pushEvent({
    type: 'outgoing_message',
    sender: business.whatsapp.phoneNumberId,
    recipient,
    messageId,
    messageText: body,
    messageType: 'text',
    direction: 'outgoing',
    status: 'accepted',
    businessId,
    payload: { request: payload, response: result.body, source },
  })
  return { ok: true, messageId, meta: result.body }
}

async function sendWhatsAppAudio(business, to, audioBuffer, mimeType, source = 'api', options = {}) {
  const recipient = normalizePhone(to)
  const businessId = business?.id || 'lab'
  if (!recipient) return { ok: false, error: 'Recipient required' }
  if (!Buffer.isBuffer(audioBuffer) || !audioBuffer.byteLength) {
    return { ok: false, error: 'Audio buffer empty' }
  }

  if (!business?.whatsapp?.accessToken || !business?.whatsapp?.phoneNumberId) {
    if (options.labLocalFallback) {
      const displayText = String(options.textForDisplay || '').trim() || '[voice reply]'
      const audioClipId = storeChatAudioClip(audioBuffer, mimeType || 'audio/ogg', 'outgoing_tts_lab')
      return {
        ...pushLabLocalOutgoing(businessId, recipient, displayText, source, {
          skipHistory: options.skipHistory,
          messageType: 'audio',
          audioClipId,
          ttsMeta: options.ttsMeta || null,
          phoneNumberId: business?.whatsapp?.phoneNumberId,
        }),
        audioClipId,
        mediaId: null,
      }
    }
    return { ok: false, error: 'Business WhatsApp is not connected' }
  }

  const upload = await uploadWhatsAppMedia({
    buffer: audioBuffer,
    mimeType: mimeType || 'audio/ogg',
    filename: 'reply.ogg',
    accessToken: business.whatsapp.accessToken,
    phoneNumberId: business.whatsapp.phoneNumberId,
    apiVersion: API_VERSION,
  })
  if (!upload.ok) {
    return { ok: false, error: upload.error || 'Upload failed' }
  }

  const payload = {
    messaging_product: 'whatsapp',
    to: recipient,
    type: 'audio',
    audio: { id: upload.mediaId, voice: true },
  }
  const result = await metaFetchForBusiness(
    business,
    `/${business.whatsapp.phoneNumberId}/messages`,
    { method: 'POST', body: JSON.stringify(payload) },
  )
  if (!result.ok) {
    return { ok: false, error: result.body?.error?.message || 'Audio send failed', meta: result.body }
  }
  const messageId = result.body?.messages?.[0]?.id || null
  messagesSent += 1
  const displayText = String(options.textForDisplay || '').trim() || '[voice reply]'
  if (!options.skipHistory) appendChatHistory(businessId, recipient, 'assistant', displayText)
  const audioClipId = storeChatAudioClip(audioBuffer, mimeType || 'audio/ogg', 'outgoing_tts')
  pushEvent({
    type: 'outgoing_message',
    sender: business.whatsapp.phoneNumberId,
    recipient,
    messageId,
    messageText: displayText,
    messageType: 'audio',
    direction: 'outgoing',
    status: 'accepted',
    businessId,
    audioClipId,
    payload: {
      request: payload,
      response: result.body,
      source,
      mediaId: upload.mediaId,
      tts: options.ttsMeta || null,
      audioClipId,
    },
  })
  return { ok: true, messageId, mediaId: upload.mediaId, audioClipId }
}

async function synthesizeReplyAudio(text) {
  const spoken = prepareTextForSpeech(text)
  if (!spoken) return { ok: false, error: 'Empty text after speech cleanup' }
  if (!inworldApiKey) return { ok: false, error: 'INWORLD_API_KEY is not configured for TTS' }
  const speech = await synthesizeSpeechWithInworld({
    text: spoken,
    apiKey: inworldApiKey,
    voiceId: inworldVoiceId,
    modelId: inworldTtsModel,
  })
  if (!speech.ok) return speech
  return {
    ok: true,
    buffer: speech.buffer,
    mimeType: speech.mimeType,
    filename: speech.filename || 'reply.ogg',
    provider: 'inworld',
    ttsMeta: {
      status: 'completed',
      provider: 'inworld',
      model: speech.model,
      voice: speech.voice,
      chunks: speech.chunks,
      durationMs: speech.durationMs,
    },
  }
}

async function deliverAiReply(business, to, text, source = 'api') {
  const raw = String(text || '').trim()
  const mode = responseMode
  const body = mode === 'voice' || mode === 'both' ? prepareTextForSpeech(raw) || raw : raw
  const recipient = normalizePhone(to)
  if (!recipient || !body) return { ok: false, error: 'Recipient and text required' }

  appendChatHistory(business?.id || 'lab', recipient, 'assistant', body)

  const outcome = {
    textSent: false,
    audioSent: false,
    textMessageId: null,
    audioMessageId: null,
    ttsStatus: 'skipped',
    ttsError: null,
    ttsProvider: null,
  }
  const labLocalFallback = !business?.whatsapp?.accessToken || !business?.whatsapp?.phoneNumberId
  const wantText = mode === 'text' || mode === 'both'
  const wantVoice = mode === 'voice' || mode === 'both'

  if (wantText) {
    const sent = await sendWhatsAppText(business, recipient, body, source, {
      skipHistory: true,
      labLocalFallback,
    })
    if (sent.ok) {
      outcome.textSent = true
      outcome.textMessageId = sent.messageId || null
    } else if (mode === 'text') {
      return { ok: false, error: sent.error || 'Text send failed', ...outcome }
    }
  }

  if (wantVoice) {
    const audio = await synthesizeReplyAudio(body)
    if (!audio.ok) {
      outcome.ttsStatus = 'failed'
      outcome.ttsError = audio.error || 'TTS failed'
    } else {
      const audioSent = await sendWhatsAppAudio(
        business,
        recipient,
        audio.buffer,
        audio.mimeType,
        `${source}_tts`,
        {
          textForDisplay: body,
          skipHistory: true,
          ttsMeta: audio.ttsMeta || null,
          labLocalFallback,
        },
      )
      audio.buffer = Buffer.alloc(0)
      if (audioSent.ok) {
        outcome.audioSent = true
        outcome.audioMessageId = audioSent.messageId || null
        outcome.ttsStatus = 'completed'
        outcome.ttsProvider = 'inworld'
      } else {
        outcome.ttsStatus = 'failed'
        outcome.ttsError = audioSent.error || 'Audio send failed'
      }
    }
  }

  const ok = mode === 'voice' ? outcome.audioSent : outcome.textSent || outcome.audioSent
  return { ok, reply: body, responseMode: mode, ...outcome }
}

function buildSystemPrompt(businessId, phone = '') {
  const bookingActive = phone ? wizardIsActive(phone) : false
  const wizardView = phone ? publicWizardView(getWizard(phone)) : null
  const voiceMode = responseMode === 'voice' || responseMode === 'both'
  return [
    'You are the Slotani WhatsApp assistant.',
    `You are answering for business id ${businessId}.`,
    'Use this customer chat history as memory. Do not mix customers.',
    VOICE_REPLY_STYLE_RULES,
    voiceMode
      ? 'Current delivery mode is VOICE. Keep replies short and clear for speech.'
      : 'Keep replies short and WhatsApp-friendly.',
    BOOKING_FLOW_GUIDE,
    bookingStatePromptBlock(wizardView),
    bookingActive ? 'Booking wizard is ACTIVE for this customer.' : '',
    '--- KNOWLEDGE ---',
    knowledgeDocument.trim(),
    '--- END ---',
  ]
    .filter(Boolean)
    .join('\n')
}

async function generateAiReply(businessId, phone) {
  return runWithBookingPhone(phone, async () => {
    const history = getChatHistory(businessId, phone)
    const bookingActive = wizardIsActive(phone)
    const lastUser = [...history].reverse().find((m) => m.role === 'user')?.content || ''
    const bookingTurn =
      bookingActive ||
      isBookingIntent(lastUser) ||
      looksLikeOtpCode(lastUser) ||
      (looksLikeEmailAndName(lastUser) && bookingActive)
    const systemPrompt = buildSystemPrompt(businessId, phone)
    const result = await inworldReplyWithTools({
      history,
      systemPrompt,
      inworldApiKey,
      inworldModel,
      bookingActive: bookingTurn || bookingActive,
      maxToolRounds: bookingTurn ? 10 : undefined,
    })
    if (!result?.ok) return result
    if (
      bookingTurn &&
      claimsBookingConfirmed(result.reply) &&
      !verifyOtpSucceeded(result.toolCalls || [])
    ) {
      return {
        ...result,
        reply:
          'I still need to finish booking with live Slotani APIs. Please share the outlet, service, and time again.',
        note: 'Blocked hallucinated confirmation',
      }
    }
    return result
  })
}

async function processIncomingMessage({ business, phone, messageText, messageId, source, pipeline }) {
  const from = normalizePhone(phone)
  const text = String(messageText || '').trim()
  if (!from || !text) return { ok: false, error: 'phone and messageText required' }
  if (!business?.autoReplyEnabled) {
    return { ok: false, error: 'auto-reply disabled for this business', skipped: true }
  }
  if (!inworldApiKey) return { ok: false, error: 'INWORLD_API_KEY is not configured' }

  const pipe =
    pipeline ||
    createActivityPipeline(
      publishAiActivity,
      {
        phone: from,
        source: source || 'whatsapp_auto_reply',
        provider: 'inworld',
        question: text,
        reply: null,
        ok: false,
        businessId: business.id,
        responseMode,
      },
      'text',
    )

  pipe.set('llm', 'running', 'Provider: inworld')
  const ai = await generateAiReply(business.id, from)
  if (!ai.ok) {
    pipe.set('llm', 'failed', ai.error || 'AI failed')
    pipe.finish({ ok: false, error: ai.error || 'AI failed', question: text, provider: 'inworld' })
    return ai
  }
  pipe.set('llm', 'done', `Reply ready (${String(ai.reply || '').length} chars)`)
  if (Array.isArray(ai.toolCalls) && ai.toolCalls.length) {
    pipe.set('tools', 'done', `${ai.toolCalls.length} tool call(s)`)
  } else {
    pipe.set('tools', 'skipped', 'No tools used')
  }

  pipe.set('tts', 'running', responseMode === 'text' ? 'Text-only' : 'Inworld TTS')
  const sent = await deliverAiReply(business, from, ai.reply, source || 'inworld_auto_reply')
  if (sent.ok) {
    if (responseMode === 'text') pipe.set('tts', 'skipped', 'Text-only mode')
    else if (sent.audioSent) pipe.set('tts', 'done', 'Audio via inworld')
    else pipe.set('tts', 'failed', sent.ttsError || 'TTS failed')
    pipe.set('send', 'done', sent.labLocal || sent.textMessageId?.startsWith?.('lab_') ? 'lab_local' : 'sent')
  } else {
    pipe.set('send', 'failed', sent.error || 'Send failed')
  }
  pipe.finish({
    ok: Boolean(sent.ok),
    reply: ai.reply,
    error: sent.ok ? null : sent.error || null,
    provider: 'inworld',
    question: text,
    toolCalls: ai.toolCalls || [],
    delivery: sent,
  })
  return { ok: Boolean(sent.ok), reply: ai.reply, send: sent, provider: 'inworld' }
}

function extractMessageText(message) {
  if (!message) return ''
  if (message.type === 'text') return String(message.text?.body || '').trim()
  if (message.type === 'button') return String(message.button?.text || message.button?.payload || '').trim()
  if (message.type === 'interactive') {
    return String(
      message.interactive?.button_reply?.title ||
        message.interactive?.list_reply?.title ||
        '',
    ).trim()
  }
  return ''
}

function isAudioMessage(message) {
  return message?.type === 'audio' && Boolean(message?.audio?.id)
}

async function handleIncomingVoiceMessage(business, message, ctx = {}) {
  const from = message?.from || null
  const messageId = message?.id || null
  const mediaId = message?.audio?.id || null
  const mimeType = message?.audio?.mime_type || 'audio/ogg'
  if (!from || !mediaId || !business) return
  if (markProcessedMessageId(messageId)) return
  if (!groqApiKey) {
    await sendWhatsAppText(business, from, VOICE_FALLBACK_REPLY, 'voice_no_whisper', {
      labLocalFallback: true,
    })
    return
  }

  const pipeline = createActivityPipeline(
    publishAiActivity,
    {
      phone: from,
      source: 'whatsapp_voice_auto_reply',
      provider: 'inworld',
      question: '[voice note]',
      businessId: business.id,
      responseMode,
    },
    'voice_in',
  )
  pipeline.start(`Voice from ${from}`)

  try {
    pipeline.set('download', 'running', 'Fetching WhatsApp media')
    const downloaded = await downloadWhatsAppMedia({
      mediaId,
      accessToken: business.whatsapp.accessToken,
      apiVersion: API_VERSION,
    })
    if (!downloaded.ok) {
      pipeline.set('download', 'failed', downloaded.error)
      pipeline.finish({ ok: false, error: downloaded.error })
      return
    }
    pipeline.set('download', 'done', `${downloaded.buffer?.length || 0} bytes`)
    const playMime = downloaded.mimeType || mimeType
    const audioClipId = storeChatAudioClip(downloaded.buffer, playMime, 'incoming_voice')
    if (ctx.eventId) updateEvent(ctx.eventId, { audioClipId })

    pipeline.set('transcribe', 'running', 'Whisper STT')
    const transcribed = await transcribeAudioWithGroq({
      buffer: downloaded.buffer,
      mimeType: playMime,
      groqApiKey,
      model: process.env.GROQ_WHISPER_MODEL || GROQ_WHISPER_DEFAULT_MODEL,
    })
    downloaded.buffer = Buffer.alloc(0)
    if (!transcribed.ok) {
      pipeline.set('transcribe', 'failed', transcribed.error)
      pipeline.finish({ ok: false, error: transcribed.error })
      await sendWhatsAppText(business, from, VOICE_FALLBACK_REPLY, 'voice_stt_failed', {
        labLocalFallback: true,
      })
      return
    }
    const text = transcribed.text.trim()
    pipeline.set('transcribe', 'done', `${text.length} chars`)
    if (ctx.eventId) {
      updateEvent(ctx.eventId, {
        messageText: text,
        transcriptionStatus: 'completed',
        payload: { transcription: { status: 'completed', text, model: transcribed.model } },
      })
    }
    appendChatHistory(business.id, from, 'user', text)
    await processIncomingMessage({
      business,
      phone: from,
      messageText: text,
      messageId,
      source: 'whatsapp_voice_auto_reply',
      pipeline,
    })
  } catch (err) {
    const messageText = err instanceof Error ? err.message : String(err)
    pipeline.finish({ ok: false, error: messageText })
  }
}

async function maybeAutoReply(business, message) {
  if (!business?.autoReplyEnabled) return
  if (!message?.from || !message?.id) return
  if (markProcessedMessageId(message.id)) return
  const text = extractMessageText(message)
  if (!text) return
  await processIncomingMessage({
    business,
    phone: message.from,
    messageText: text,
    messageId: message.id,
    source: 'whatsapp_auto_reply',
  })
}

function parseWebhookPayload(body) {
  const entries = Array.isArray(body?.entry) ? body.entry : []
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : []
    for (const change of changes) {
      const value = change?.value || {}
      const metadata = value.metadata || {}
      const phoneNumberId = metadata.phone_number_id || null
      const businessPhone = metadata.display_phone_number || phoneNumberId
      const business = phoneNumberId ? businessStore.findByPhoneNumberId(phoneNumberId) : null

      if (Array.isArray(value.messages)) {
        for (const message of value.messages) {
          messagesReceived += 1
          const audio = isAudioMessage(message)
          const messageText = audio ? '[voice — processing…]' : extractMessageText(message)
          if (!audio && message.from && messageText && business) {
            appendChatHistory(business.id, message.from, 'user', messageText)
          }
          const stored = pushEvent({
            type: 'incoming_message',
            sender: message.from || null,
            recipient: businessPhone,
            messageId: message.id || null,
            messageText,
            messageType: message.type || 'unknown',
            direction: 'incoming',
            transcriptionStatus: audio ? 'processing' : null,
            businessId: business?.id || null,
            payload: {
              message,
              contacts: value.contacts || [],
              metadata,
              businessId: business?.id || null,
              unmatched: !business,
            },
          })
          if (!business) {
            console.warn('[webhook] no business for phone_number_id', phoneNumberId)
            continue
          }
          if (audio) {
            void handleIncomingVoiceMessage(business, message, {
              eventId: stored.id,
              businessPhone,
            })
          } else {
            void maybeAutoReply(business, message)
          }
        }
      }

      if (Array.isArray(value.statuses)) {
        for (const statusItem of value.statuses) {
          const status = String(statusItem.status || '').toLowerCase()
          let type = 'raw_webhook'
          if (status === 'sent') type = 'status_sent'
          else if (status === 'delivered') type = 'status_delivered'
          else if (status === 'read') type = 'status_read'
          else if (status === 'failed') type = 'status_failed'
          pushEvent({
            type,
            sender: businessPhone,
            recipient: statusItem.recipient_id || null,
            messageId: statusItem.id || null,
            status,
            direction: 'outgoing',
            businessId: business?.id || null,
            payload: statusItem,
          })
        }
      }
    }
  }
}

// ---------- routes ----------

app.get('/api/whatsapp/health', (_req, res) => {
  res.json({
    ok: true,
    backend: 'up',
    timestamp: nowIso(),
    mode: 'multi-business-whatsapp',
    ai: { chat: 'inworld', stt: 'groq-whisper', tts: 'inworld' },
    businessCount: businessStore.count(),
    connectedBusinessCount: businessStore.connectedCount(),
    webhookVerifiedAt,
    messagesSent,
    messagesReceived,
  })
})

app.get('/api/whatsapp/config', (_req, res) => {
  res.json(safeConfig())
})

app.get('/api/playground/settings', (_req, res) => {
  res.json({ ok: true, settings: playgroundSettings.getPublic(), storage: 'database' })
})

app.post('/api/playground/settings', async (req, res) => {
  const settings = await playgroundSettings.updateAsync(req.body || {})
  res.json({ ok: true, settings, config: safeConfig(), storage: 'database' })
})

/** Prove Playground App ID + Secret match Meta (does not use an OAuth code). */
app.post('/api/playground/verify-meta', async (_req, res) => {
  const pg = playgroundSettings.get()
  const appId = String(pg.metaAppId || process.env.META_APP_ID || '').trim()
  const fromDb = String(pg.metaAppSecret || '').trim()
  const fromEnv = String(process.env.META_APP_SECRET || '').trim()
  const appSecret = fromDb || fromEnv
  const result = await verifyMetaAppCredentials({
    appId,
    appSecret,
    apiVersion: API_VERSION,
  })
  res.status(result.ok ? 200 : 400).json({
    ...result,
    secretSource: fromDb ? 'playground_db' : fromEnv ? 'env_META_APP_SECRET' : 'none',
    hasDbSecret: Boolean(fromDb),
    hasEnvSecret: Boolean(fromEnv),
    embeddedSignupConfigId: normalizeEmbeddedSignupConfigId(pg.embeddedSignupConfigId || ''),
    config: safeConfig(),
  })
})

app.post('/api/lab/public-base', async (req, res) => {
  const origin = normalizeOrigin(String(req.body?.origin || '').trim())
  if (!origin) {
    return res.status(400).json({
      ok: false,
      error: 'origin required (must be your API host, e.g. https://whatsapp-meta-api.onrender.com)',
    })
  }
  if (isFrontendOnlyOrigin(origin)) {
    return res.status(400).json({
      ok: false,
      error:
        'Public base URL must be the backend API host (Render), not the frontend (yetiwize.com). Example: https://whatsapp-meta-api.onrender.com',
    })
  }
  rememberedPublicBase = origin
  await playgroundSettings.setPublicBaseUrlAsync(origin)
  res.json({ ok: true, publicBaseUrl: getPublicBase(), config: safeConfig() })
})

app.get('/api/businesses', (_req, res) => {
  res.json({ ok: true, businesses: businessStore.list() })
})

app.post('/api/businesses', (req, res) => {
  const biz = businessStore.create({
    name: req.body?.name,
    autoReplyEnabled: req.body?.autoReplyEnabled,
  })
  pushEvent({
    type: 'raw_webhook',
    messageText: `Business created: ${biz.name}`,
    businessId: biz.id,
    payload: { source: 'business_create', business: biz },
  })
  res.json({ ok: true, business: biz, config: safeConfig() })
})

app.patch('/api/businesses/:id', (req, res) => {
  const biz = businessStore.update(req.params.id, req.body || {})
  if (!biz) return res.status(404).json({ ok: false, error: 'Business not found' })
  res.json({ ok: true, business: biz, config: safeConfig() })
})

app.delete('/api/businesses/:id', (req, res) => {
  const ok = businessStore.remove(req.params.id)
  if (!ok) return res.status(404).json({ ok: false, error: 'Business not found' })
  res.json({ ok: true, config: safeConfig() })
})

/**
 * Embedded Signup OAuth callback.
 * Browser sends { code, wabaId, phoneNumberId } after FB.login.
 */
app.post('/api/businesses/:id/whatsapp/oauth', async (req, res) => {
  const businessId = req.params.id
  const business = businessStore.get(businessId)
  if (!business) return res.status(404).json({ ok: false, error: 'Business not found' })

  const code = String(req.body?.code || '').trim()
  const wabaId = String(req.body?.wabaId || req.body?.waba_id || '').trim()
  const phoneNumberId = String(req.body?.phoneNumberId || req.body?.phone_number_id || '').trim()
  const pg = playgroundSettings.get()

  try {
    const exchanged = await exchangeEmbeddedSignupCode({
      appId: pg.metaAppId,
      appSecret: pg.metaAppSecret,
      code,
      redirectUri: String(req.body?.redirectUri || req.body?.redirect_uri || '').trim(),
      apiVersion: API_VERSION,
    })
    if (!exchanged.ok) {
      return res.status(400).json({
        ok: false,
        error: exchanged.error,
        meta: exchanged.meta,
        hint: exchanged.hint,
        redirectUriUsed: exchanged.redirectUriUsed,
      })
    }

    if (phoneNumberId) {
      const registered = await registerPhoneNumber({
        accessToken: exchanged.accessToken,
        phoneNumberId,
        apiVersion: API_VERSION,
        pin: req.body?.pin,
      })
      if (!registered.ok) {
        console.warn('[oauth] phone register warning', registered.error)
      }
    }

    let displayPhoneNumber = null
    let verifiedName = null
    if (phoneNumberId) {
      const details = await fetchPhoneDetails({
        accessToken: exchanged.accessToken,
        phoneNumberId,
        apiVersion: API_VERSION,
      })
      if (details.ok) {
        displayPhoneNumber = details.displayPhoneNumber
        verifiedName = details.verifiedName
      }
    }

    let wabaSubscribed = false
    if (wabaId) {
      const sub = await subscribeWabaApps({
        accessToken: exchanged.accessToken,
        wabaId,
        apiVersion: API_VERSION,
      })
      wabaSubscribed = Boolean(sub.ok)
      if (!sub.ok) console.warn('[oauth] waba subscribe failed', sub.error)
    }

    if (!phoneNumberId) {
      return res.status(400).json({
        ok: false,
        error:
          'phone_number_id missing from Embedded Signup session. Listen for WA_EMBEDDED_SIGNUP message events.',
      })
    }

    const connected = businessStore.connectWhatsApp(businessId, {
      accessToken: exchanged.accessToken,
      phoneNumberId,
      wabaId: wabaId || null,
      displayPhoneNumber,
      verifiedName,
      wabaSubscribed,
    })

    pushEvent({
      type: 'raw_webhook',
      messageText: `WhatsApp OAuth connected for ${connected.name}`,
      businessId,
      payload: {
        source: 'whatsapp_oauth',
        phoneNumberId,
        wabaId,
        displayPhoneNumber,
        wabaSubscribed,
      },
    })
    broadcastSse({ kind: 'connection', businessId })

    return res.json({
      ok: true,
      business: connected,
      config: safeConfig(),
      note: 'Business connected via Embedded Signup OAuth',
    })
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'OAuth connect failed',
    })
  }
})

/**
 * Lab fallback: paste token + phone number id (no Embedded Signup required).
 */
app.post('/api/businesses/:id/whatsapp/connect-manual', async (req, res) => {
  const businessId = req.params.id
  if (!businessStore.get(businessId)) {
    return res.status(404).json({ ok: false, error: 'Business not found' })
  }
  const accessToken = String(req.body?.accessToken || '').trim()
  const phoneNumberId = String(req.body?.phoneNumberId || '').trim()
  const wabaId = String(req.body?.wabaId || '').trim() || null
  if (!accessToken || !phoneNumberId) {
    return res.status(400).json({ ok: false, error: 'accessToken and phoneNumberId required' })
  }

  try {
    const details = await fetchPhoneDetails({ accessToken, phoneNumberId, apiVersion: API_VERSION })
    let wabaSubscribed = false
    if (wabaId) {
      const sub = await subscribeWabaApps({ accessToken, wabaId, apiVersion: API_VERSION })
      wabaSubscribed = Boolean(sub.ok)
    }
    const connected = businessStore.connectWhatsApp(businessId, {
      accessToken,
      phoneNumberId,
      wabaId,
      displayPhoneNumber: details.ok ? details.displayPhoneNumber : null,
      verifiedName: details.ok ? details.verifiedName : null,
      wabaSubscribed,
    })
    pushEvent({
      type: 'raw_webhook',
      messageText: `WhatsApp manual connect for ${connected.name}`,
      businessId,
      payload: { source: 'whatsapp_manual_connect', phoneNumberId, wabaId },
    })
    broadcastSse({ kind: 'connection', businessId })
    return res.json({ ok: true, business: connected, config: safeConfig() })
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Manual connect failed',
    })
  }
})

app.post('/api/businesses/:id/whatsapp/disconnect', (req, res) => {
  const biz = businessStore.disconnectWhatsApp(req.params.id)
  if (!biz) return res.status(404).json({ ok: false, error: 'Business not found' })
  res.json({ ok: true, business: biz, config: safeConfig() })
})

app.post('/api/businesses/:id/whatsapp/subscribe', async (req, res) => {
  const business = businessStore.get(req.params.id)
  if (!business) return res.status(404).json({ ok: false, error: 'Business not found' })
  if (!business.whatsapp?.accessToken || !business.whatsapp?.wabaId) {
    return res.status(400).json({ ok: false, error: 'Connect WhatsApp with a WABA id first' })
  }
  const sub = await subscribeWabaApps({
    accessToken: business.whatsapp.accessToken,
    wabaId: business.whatsapp.wabaId,
    apiVersion: API_VERSION,
  })
  if (!sub.ok) return res.status(400).json(sub)
  const updated = businessStore.patchWhatsApp(business.id, {
    wabaSubscribed: true,
    wabaSubscribedAt: nowIso(),
  })
  res.json({ ok: true, business: updated, config: safeConfig() })
})

app.post('/api/whatsapp/simulate-inbound', (req, res) => {
  const businessId = String(req.body?.businessId || '').trim()
  let business = businessId ? businessStore.get(businessId) : null
  if (!business) {
    business = businessStore.list().map((b) => businessStore.get(b.id)).find((b) => b?.whatsapp?.phoneNumberId) ||
      businessStore.get(businessStore.list()[0]?.id)
  }
  if (!business) {
    return res.status(400).json({
      ok: false,
      error: 'Create a business first (Businesses → Add business)',
    })
  }

  const from =
    normalizePhone(req.body?.from || req.body?.phone || '9779800000001') || '9779800000001'
  const text =
    String(req.body?.text || 'Hello from lab simulate-inbound').trim() ||
    'Hello from lab simulate-inbound'
  const messageId = `wamid.lab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const phoneNumberId = business.whatsapp?.phoneNumberId || `lab_${business.id}`

  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: business.whatsapp?.wabaId || 'LAB_WABA',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: business.whatsapp?.displayPhoneNumber || phoneNumberId,
                phone_number_id: phoneNumberId,
              },
              contacts: [{ profile: { name: 'Lab Tester' }, wa_id: from }],
              messages: [
                {
                  from,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  }

  // Ensure lab businesses without Meta still route by phone_number_id
  if (!business.whatsapp?.phoneNumberId) {
    businessStore.connectWhatsApp(business.id, {
      accessToken: business.whatsapp?.accessToken || 'lab_local_token',
      phoneNumberId,
      wabaId: business.whatsapp?.wabaId || null,
      displayPhoneNumber: business.whatsapp?.displayPhoneNumber || null,
      verifiedName: business.whatsapp?.verifiedName || business.name,
      wabaSubscribed: false,
    })
    business = businessStore.get(business.id)
  }

  webhookPostsReceived += 1
  pushEvent({
    type: 'raw_webhook',
    messageText: 'WhatsApp simulate-inbound (lab)',
    businessId: business.id,
    payload: { source: 'simulate_inbound', from, text, messageId, businessId: business.id },
  })
  parseWebhookPayload(payload)

  return res.json({
    ok: true,
    simulated: true,
    businessId: business.id,
    from,
    text,
    messageId,
    note: business.whatsapp?.accessToken && business.whatsapp.accessToken !== 'lab_local_token'
      ? 'Simulated inbound. Auto-reply may send via Meta if connected.'
      : 'Simulated inbound. Replies appear as lab_local in Chat when Meta is not connected.',
  })
})

app.post('/api/whatsapp/send', async (req, res) => {
  const businessId = String(req.body?.businessId || '').trim()
  const business = businessId ? businessStore.get(businessId) : null
  if (!business) {
    return res.status(400).json({ ok: false, error: 'businessId is required' })
  }
  const to = normalizePhone(req.body?.to)
  const text = String(req.body?.text || '').trim()
  const result = await sendWhatsAppText(business, to, text, 'api_send', { labLocalFallback: true })
  if (!result.ok) return res.status(400).json(result)
  res.json({ ok: true, ...result, config: safeConfig() })
})

app.get('/api/auto-reply', (_req, res) => {
  res.json({ ok: true, config: safeConfig() })
})

app.post('/api/auto-reply', async (req, res) => {
  const body = req.body || {}
  if (typeof body.knowledgeDocument === 'string') {
    knowledgeDocument = body.knowledgeDocument
    persistKnowledgeDocument(knowledgeDocument)
  }
  if (typeof body.inworldModel === 'string' && body.inworldModel.trim()) {
    inworldModel = body.inworldModel.trim()
  }
  if (typeof body.inworldVoiceId === 'string' && body.inworldVoiceId.trim()) {
    inworldVoiceId = body.inworldVoiceId.trim()
  }
  if (typeof body.inworldTtsModel === 'string' && body.inworldTtsModel.trim()) {
    inworldTtsModel = body.inworldTtsModel.trim()
  }
  if (typeof body.inworldApiKey === 'string') {
    const next = normalizeInworldApiKey(body.inworldApiKey)
    if (next && !next.includes('•')) inworldApiKey = next
  }
  if (typeof body.groqApiKey === 'string') {
    const next = body.groqApiKey.trim()
    if (next && !next.includes('•')) groqApiKey = next
  }
  if (typeof body.responseMode === 'string') {
    responseMode = normalizeResponseMode(body.responseMode)
  }
  persistAutoReplySettings()
  await playgroundSettings.updateAsync({
    knowledgeDocument,
    inworldModel,
    inworldVoiceId,
    inworldTtsModel,
    inworldApiKey,
    groqApiKey,
    responseMode,
  })
  res.json({ ok: true, config: safeConfig(), storage: 'database' })
})

app.post('/api/auto-reply/test', async (req, res) => {
  const businessId = String(req.body?.businessId || businessStore.list()[0]?.id || '').trim()
  const business = businessStore.get(businessId)
  if (!business) {
    return res.status(400).json({ ok: false, error: 'Create a business first' })
  }
  const phone = normalizePhone(req.body?.phone || '9779800000001') || '9779800000001'
  const question = String(req.body?.question || '').trim()
  if (!question) return res.status(400).json({ ok: false, error: 'question required' })

  appendChatHistory(business.id, phone, 'user', question)
  const pipeline = createActivityPipeline(
    publishAiActivity,
    {
      phone,
      source: 'local_test',
      provider: 'inworld',
      question,
      businessId: business.id,
      responseMode: 'text',
    },
    'text',
  )
  pipeline.start(`Local test · ${phone}`)
  pipeline.set('received', 'done', question)
  pipeline.set('llm', 'running', 'Provider: inworld')
  try {
    const ai = await generateAiReply(business.id, phone)
    if (!ai.ok) {
      pipeline.set('llm', 'failed', ai.error)
      const activity = pipeline.finish({ ok: false, error: ai.error, question })
      return res.status(400).json({ ok: false, error: ai.error, activityId: activity.id })
    }
    appendChatHistory(business.id, phone, 'assistant', ai.reply)
    pipeline.set('llm', 'done', `Reply ready (${ai.reply.length} chars)`)
    pipeline.set('tools', ai.toolCalls?.length ? 'done' : 'skipped', null)
    pipeline.set('tts', 'skipped', 'Local test - no WhatsApp send')
    pipeline.set('send', 'skipped', 'Local test - no WhatsApp send')
    const activity = pipeline.finish({
      ok: true,
      reply: ai.reply,
      question,
      provider: 'inworld',
      toolCalls: ai.toolCalls || [],
    })
    return res.json({
      ok: true,
      reply: ai.reply,
      provider: 'inworld',
      phone,
      businessId: business.id,
      toolCalls: ai.toolCalls || [],
      activityId: activity.id,
      note: 'Local Inworld test only - no WhatsApp message was sent',
    })
  } catch (err) {
    const error = err instanceof Error ? err.message : 'AI test failed'
    pipeline.finish({ ok: false, error, question })
    return res.status(500).json({ ok: false, error })
  }
})

app.post('/api/auto-reply/test-tts', async (req, res) => {
  const text = String(req.body?.text || 'Hello from Slotani. This is a voice reply test.').trim()
  if (typeof req.body?.voice === 'string' && req.body.voice.trim()) {
    inworldVoiceId = req.body.voice.trim()
  }
  const speech = await synthesizeReplyAudio(text)
  if (!speech.ok) {
    return res.status(400).json({ ok: false, error: speech.error, config: safeConfig() })
  }
  const audioClipId = storeChatAudioClip(speech.buffer, speech.mimeType, 'tts_test')
  speech.buffer = Buffer.alloc(0)
  return res.json({
    ok: true,
    audioClipId,
    provider: 'inworld',
    voice: speech.ttsMeta?.voice || inworldVoiceId,
    model: speech.ttsMeta?.model || inworldTtsModel,
    config: safeConfig(),
    note: 'TTS test via Inworld - nothing sent to WhatsApp',
  })
})

app.get('/api/ai-activity', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 40, 80)
  res.json({ ok: true, activities: listAiActivity(limit), tools: listSlotaniToolNames() })
})

app.delete('/api/ai-activity', (_req, res) => {
  clearAiActivity()
  broadcastSse({ kind: 'ai_activity_cleared' })
  res.json({ ok: true, activities: [] })
})

app.get('/api/whatsapp/conversations', (req, res) => {
  const businessId = String(req.query.businessId || '').trim()
  /** @type {Map<string, { phone: string, lastText: string | null, lastAt: string | null, count: number, memoryCount: number, businessId: string | null }>} */
  const map = new Map()
  for (const event of events) {
    if (event.type !== 'incoming_message' && event.type !== 'outgoing_message') continue
    if (businessId && event.businessId && event.businessId !== businessId) continue
    const phone =
      event.direction === 'incoming' || event.type === 'incoming_message'
        ? normalizePhone(event.sender)
        : normalizePhone(event.recipient)
    if (!phone) continue
    const key = `${event.businessId || 'lab'}:${phone}`
    const prev = map.get(key)
    if (!prev) {
      map.set(key, {
        phone,
        lastText: event.messageText,
        lastAt: event.timestamp,
        count: 1,
        memoryCount: (chatHistories.get(memoryKey(event.businessId || 'lab', phone)) || []).length,
        businessId: event.businessId || null,
      })
    } else {
      prev.count += 1
      if (!prev.lastAt || String(event.timestamp) > String(prev.lastAt)) {
        prev.lastAt = event.timestamp
        prev.lastText = event.messageText
      }
    }
  }
  const conversations = [...map.values()].sort((a, b) =>
    String(b.lastAt || '').localeCompare(String(a.lastAt || '')),
  )
  res.json({ conversations, source: 'memory' })
})

app.get('/api/whatsapp/memory/:phone', (req, res) => {
  const businessId = String(req.query.businessId || 'lab').trim() || 'lab'
  const phone = normalizePhone(req.params.phone)
  const messages = getChatHistory(businessId, phone)
  res.json({
    ok: true,
    phone,
    businessId,
    count: messages.length,
    max: MAX_HISTORY_MESSAGES,
    persisted: true,
    messages,
  })
})

app.delete('/api/whatsapp/memory/:phone', (req, res) => {
  const businessId = String(req.query.businessId || 'lab').trim() || 'lab'
  const phone = normalizePhone(req.params.phone)
  const cleared = clearChatHistory(businessId, phone)
  res.json({ ok: true, phone, businessId, cleared, config: safeConfig() })
})

app.get('/api/whatsapp/audio/:clipId', (req, res) => {
  const clip = getChatAudioClip(req.params.clipId)
  if (!clip) return res.status(404).json({ ok: false, error: 'Clip not found or expired' })
  res.setHeader('Content-Type', clip.mimeType || 'audio/ogg')
  res.setHeader('Cache-Control', 'no-store')
  return res.send(clip.buffer)
})

app.get('/api/whatsapp/events', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 300)
  res.json({
    events: events.slice(0, limit),
    messagesSent,
    messagesReceived,
    webhookVerifiedAt,
    source: 'memory',
  })
})

app.get('/api/whatsapp/events/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders?.()
  res.write(`data: ${JSON.stringify({ kind: 'hello', timestamp: nowIso() })}\n\n`)
  sseClients.add(res)
  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`)
    } catch {
      clearInterval(heartbeat)
      sseClients.delete(res)
    }
  }, 25000)
  req.on('close', () => {
    clearInterval(heartbeat)
    sseClients.delete(res)
  })
})

app.get('/api', (_req, res) => {
  res.json({
    service: 'whatsapp-meta-test-backend',
    mode: 'multi-tenant-whatsapp',
    ai: { chat: 'inworld', stt: 'groq-whisper', tts: 'inworld' },
    health: '/api/whatsapp/health',
    healthV1: '/api/v1/health',
    webhook: '/api/webhooks/whatsapp',
    webhookLegacy: '/webhooks/whatsapp',
    tiktokWebhook: '/api/webhooks/tiktok',
    integrations: '/api/v1/integrations/whatsapp',
    tiktokIntegrations: '/api/v1/integrations/tiktok',
    businesses: '/api/businesses',
    labBusinesses: '/api/v1/lab/businesses',
  })
})

app.get('/', (_req, res) => {
  res.json({
    service: 'whatsapp-meta-test-backend',
    note: 'Multi-tenant WhatsApp + TikTok lab (Prisma). Run whatsapp-meta-test-frontend on :5173. Does not modify Slotani apps.',
    health: '/api/whatsapp/health',
    healthV1: '/api/v1/health',
    webhook: '/api/webhooks/whatsapp',
    tiktokWebhook: '/api/webhooks/tiktok',
  })
})

await bootstrapMultiTenant(app, {
  dataDir: DATA_DIR,
  apiVersion: API_VERSION,
  verifyToken: VERIFY_TOKEN,
  port: PORT,
  getPublicBaseUrl: () => getPublicBase(),
  getFrontendOrigin: () => {
    const fromEnv = String(process.env.LAB_FRONTEND_ORIGIN || '').replace(/\/$/, '')
    if (fromEnv) return fromEnv
    return 'http://localhost:5173'
  },
  getMetaApp: () => {
    const pg = playgroundSettings.get()
    return {
      metaAppId: pg.metaAppId || process.env.META_APP_ID || '',
      metaAppSecret: pg.metaAppSecret || process.env.META_APP_SECRET || '',
      embeddedSignupConfigId: normalizeEmbeddedSignupConfigId(
        pg.embeddedSignupConfigId ||
          process.env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID ||
          process.env.META_EMBEDDED_SIGNUP_CONFIG_ID ||
          '',
      ),
    }
  },
})

console.log(`WhatsApp multi-tenant lab listening on http://localhost:${PORT}`)
console.log(`Webhook: http://localhost:${PORT}/api/webhooks/whatsapp`)
console.log(`TikTok webhook: http://localhost:${PORT}/api/webhooks/tiktok`)
console.log(`AI: Inworld chat/TTS · Whisper STT (optional)`)
console.log(`Legacy JSON businesses: ${businessStore.count()} (${businessStore.connectedCount()} connected)`)
console.log(`Inworld key: ${inworldApiKey ? 'yes' : 'no'} · Groq Whisper key: ${groqApiKey ? 'yes' : 'no'}`)
