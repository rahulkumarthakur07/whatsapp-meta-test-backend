import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { verifyTikTokSignature } from '../src/tiktok/signature.js'

function sign(secret, timestamp, body) {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${body}`, 'utf8')
    .digest('hex')
  return `t=${timestamp},s=${digest}`
}

const secret = 'lab_client_secret'
const body = JSON.stringify({
  client_key: 'ck',
  event: 'authorization.removed',
  create_time: 1615338610,
  user_openid: 'act.example',
  content: '{"reason":1}',
})
const ts = Math.floor(Date.now() / 1000)
const header = sign(secret, ts, body)

const ok = verifyTikTokSignature(body, header, secret)
assert.equal(ok.ok, true)

const bad = verifyTikTokSignature(body, header, 'wrong')
assert.equal(bad.ok, false)

console.log('tiktok signature tests passed')
