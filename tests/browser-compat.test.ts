import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { DOMAIN } from '../src/crypto.ts'
import {
  attemptCharge,
  createMandate,
  getMandate,
  registerAttestation,
  registerPrincipal,
  verifyReceipt,
} from '../src/core.ts'

/** Mirrors the exact helpers used in public/admin.html. */
const browserCrypto: Crypto = (globalThis as any).crypto ?? (webcrypto as unknown as Crypto)
const encoder = new TextEncoder()

function canonical(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  const sorted: Record<string, any> = {}
  Object.keys(value)
    .sort()
    .forEach((key) => {
      if (value[key] !== undefined) sorted[key] = value[key]
    })
  return '{' + Object.keys(sorted).map((key) => JSON.stringify(key) + ':' + canonical(sorted[key])).join(',') + '}'
}
const payload = (domain: string, fields: any) => domain + ':' + canonical(fields)
const toB64 = (buffer: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)))
const fromB64 = (text: string) => {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}
async function sha256hex(text: string) {
  const digest = await browserCrypto.subtle.digest('SHA-256', encoder.encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const hashId = (domain: string, fields: any) => sha256hex(payload(domain, fields))
async function sign(domain: string, fields: any, privateKeyB64: string) {
  const key = await browserCrypto.subtle.importKey('pkcs8', fromB64(privateKeyB64), { name: 'Ed25519' }, false, ['sign'])
  const signature = await browserCrypto.subtle.sign('Ed25519', key, encoder.encode(payload(domain, fields)))
  return toB64(signature)
}
async function generateBrowserKey() {
  const pair = await browserCrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  return {
    publicKeyB64: toB64(await browserCrypto.subtle.exportKey('spki', pair.publicKey)),
    privateKeyB64: toB64(await browserCrypto.subtle.exportKey('pkcs8', pair.privateKey)),
  }
}

test('browser-generated keys and signatures are accepted by the server', async () => {
  const payerKey = await generateBrowserKey()
  const courierKey = await generateBrowserKey()
  const payerId = `browser-payer-${randomUUID().slice(0, 8)}`
  const courierId = `browser-attestor-${randomUUID().slice(0, 8)}`

  registerPrincipal({ id: payerId, type: 'payer', public_key: payerKey.publicKeyB64 })
  registerPrincipal({ id: courierId, type: 'attestor', public_key: courierKey.publicKeyB64, trust_domain: 'browser' })

  const mandateFields = {
    v: 1,
    kind: 'amanat-mandate',
    payer: payerId,
    agent_id: null,
    parent_id: null,
    payee_scope: { type: 'specific', value: 'gig:browser-worker' },
    per_txn_cap_paise: 300_000,
    total_cap_paise: 600_000,
    valid_until: Date.now() + 3_600_000,
    conditions: [{ type: 'delivery_confirmation', attestor: courierId }],
    delegable: false,
    version: 1,
    nonce: randomUUID(),
    created_at: Date.now(),
  }
  const mandate = createMandate({
    ...mandateFields,
    id: await hashId(DOMAIN.mandate, mandateFields),
    sig: await sign(DOMAIN.mandate, mandateFields, payerKey.privateKeyB64),
  })
  assert.equal(getMandate(mandate.id).state, 'ACTIVE')

  const invoiceHash = 'browser-invoice-' + randomUUID()
  const attestationFields = {
    v: 1,
    kind: 'amanat-attestation',
    attestor_id: courierId,
    claim_type: 'delivery_confirmation',
    subject_ref: invoiceHash,
    payload: { status: 'DELIVERED' },
    created_at: Date.now(),
    nonce: randomUUID(),
  }
  const attestation = registerAttestation({
    ...attestationFields,
    id: await hashId(DOMAIN.attestation, attestationFields),
    sig: await sign(DOMAIN.attestation, attestationFields, courierKey.privateKeyB64),
  })

  const chargeFields = {
    mandate_id: mandate.id,
    amount_paise: 120_000,
    payee: 'gig:browser-worker',
    rail: 'upi',
    invoice_hash: invoiceHash,
    nonce: randomUUID(),
    idempotency_key: randomUUID(),
  }
  const charge = attemptCharge({
    ...chargeFields,
    attestation_ids: [attestation.id],
    caller: payerId,
    caller_sig: await sign(DOMAIN.charge, chargeFields, payerKey.privateKeyB64),
  })
  assert.equal(charge.charge.state, 'SETTLED')
  assert.equal(charge.charge.fee_paise, 0)
  assert.ok(verifyReceipt(charge.receipt!.id).ok)
})
