import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { verifyMetaSignature } from '../src/webhook/signature.js'

test('verifyMetaSignature accepts valid HMAC', () => {
  const secret = 'test_app_secret'
  const raw = Buffer.from('{"object":"whatsapp_business_account"}', 'utf8')
  const digest = crypto.createHmac('sha256', secret).update(raw).digest('hex')
  const result = verifyMetaSignature(raw, `sha256=${digest}`, secret)
  assert.equal(result.ok, true)
})

test('verifyMetaSignature rejects bad signature', () => {
  const raw = Buffer.from('{}', 'utf8')
  const result = verifyMetaSignature(raw, 'sha256=deadbeef', 'secret')
  assert.equal(result.ok, false)
})

test('verifyMetaSignature rejects missing header', () => {
  const result = verifyMetaSignature(Buffer.from('x'), undefined, 'secret')
  assert.equal(result.ok, false)
})
