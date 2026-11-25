import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import {
  canonical,
  DOMAIN,
  generateKeypair,
  hashId,
  publicFromPrivate,
  sha256,
  signFields,
  verifyFields,
} from '../src/crypto.ts'
import { createDisclosure, verifyDisclosure } from '../src/disclosure.ts'
import {
  AppError,
  attemptCharge,
  createChildMandate,
  evaluateConditions,
  createMandate,
  finalizeLock,
  getMandate,
  rails,
  registerAttestation,
  registerPrincipal,
  revokeMandate,
  verifyChains,
  verifyReceipt,
} from '../src/core.ts'

function actor(prefix: string, type: string) {
  const id = `${prefix}_${randomUUID().slice(0, 8)}`
  const keys = generateKeypair()
  registerPrincipal({
    id,
    type,
    public_key: keys.publicKeyB64,
    ...(type === 'attestor' ? { trust_domain: 'sandbox' } : {}),
  })
  return { id, keys }
}

function rootMandate(payer: ReturnType<typeof actor>, conditions: any[] = []) {
  const nonce = 'm-' + randomUUID()
  const fields = {
    v: 1,
    kind: 'amanat-mandate',
    payer: payer.id,
    agent_id: null,
    parent_id: null,
    payee_scope: { type: 'any' as const },
    per_txn_cap_paise: 500_000,
    total_cap_paise: 1_000_000,
    valid_until: Date.now() + 3_600_000,
    conditions,
    delegable: true,
    version: 1,
    nonce,
    created_at: Date.now(),
  }
  return createMandate({
    ...fields,
    id: hashId(DOMAIN.mandate, fields),
    sig: signFields(DOMAIN.mandate, fields, payer.keys.privateKeyB64),
  })
}

function chargeInput(mandateId: string, caller: ReturnType<typeof actor>, extra: any = {}) {
  const fields = {
    mandate_id: mandateId,
    amount_paise: 150_000,
    payee: 'gig:worker',
    rail: 'upi',
    invoice_hash: sha256('test-invoice'),
    nonce: 'n-' + randomUUID(),
    idempotency_key: 'i-' + randomUUID(),
    ...extra,
  }
  return {
    ...fields,
    caller: caller.id,
    caller_sig: signFields(DOMAIN.charge, fields, caller.keys.privateKeyB64),
  }
}

test('canonical JSON and Ed25519 domain separation', () => {
  assert.equal(canonical({ b: 2, a: { z: 1, y: 2 } }), '{"a":{"y":2,"z":1},"b":2}')
  const keys = generateKeypair()
  const fields = { amount: 100, memo: 'test' }
  const sig = signFields(DOMAIN.mandate, fields, keys.privateKeyB64)
  assert.ok(verifyFields(DOMAIN.mandate, fields, sig, keys.publicKeyB64))
  assert.ok(!verifyFields(DOMAIN.attestation, fields, sig, keys.publicKeyB64))
  assert.ok(!verifyFields(DOMAIN.mandate, { ...fields, amount: 101 }, sig, keys.publicKeyB64))
  assert.equal(publicFromPrivate(keys.privateKeyB64), keys.publicKeyB64)
})

test('full journey: mandate → child mandate → attestations → escrow → receipt → revocation', () => {
  const payer = actor('payer', 'payer')
  const agent = actor('agent', 'agent')
  const invoiceAttestor = actor('invoice', 'attestor')
  const courier = actor('courier', 'attestor')
  const invoiceHash = sha256('journey-' + randomUUID())

  const root = rootMandate(payer, [
    { type: 'invoice_hash_match', attestor: invoiceAttestor.id },
    { type: 'delivery_confirmation', attestor: courier.id },
  ])

  const childFields = {
    v: 1,
    kind: 'amanat-mandate',
    payer: payer.id,
    agent_id: agent.id,
    parent_id: root.id,
    payee_scope: { type: 'specific', value: 'gig:worker' },
    per_txn_cap_paise: 200_000,
    total_cap_paise: 400_000,
    valid_until: Date.now() + 3_000_000,
    conditions: [
      { type: 'invoice_hash_match', attestor: invoiceAttestor.id },
      { type: 'delivery_confirmation', attestor: courier.id },
    ],
    delegable: false,
    version: 1,
    nonce: 'c-' + randomUUID(),
    created_at: Date.now(),
  }
  const child = createChildMandate({
    ...childFields,
    id: hashId(DOMAIN.mandate, childFields),
    sig: signFields(DOMAIN.mandate, childFields, payer.keys.privateKeyB64),
  })
  assert.equal(getMandate(child.id).state, 'ACTIVE')

  const invoiceFields = {
    v: 1,
    kind: 'amanat-attestation',
    attestor_id: invoiceAttestor.id,
    claim_type: 'invoice_hash_match',
    subject_ref: invoiceHash,
    payload: { hash: invoiceHash },
    created_at: Date.now(),
    nonce: 'a1-' + randomUUID(),
  }
  const invoice = registerAttestation({
    ...invoiceFields,
    id: hashId(DOMAIN.attestation, invoiceFields),
    sig: signFields(DOMAIN.attestation, invoiceFields, invoiceAttestor.keys.privateKeyB64),
  })
  const deliveryFields = {
    v: 1,
    kind: 'amanat-attestation',
    attestor_id: courier.id,
    claim_type: 'delivery_confirmation',
    subject_ref: invoiceHash,
    payload: { status: 'DELIVERED' },
    created_at: Date.now(),
    nonce: 'a2-' + randomUUID(),
  }
  const delivery = registerAttestation({
    ...deliveryFields,
    id: hashId(DOMAIN.attestation, deliveryFields),
    sig: signFields(DOMAIN.attestation, deliveryFields, courier.keys.privateKeyB64),
  })

  const charge = attemptCharge({
    ...chargeInput(child.id, agent, { invoice_hash: invoiceHash }),
    attestation_ids: [invoice.id, delivery.id],
    hold: true,
  })
  assert.equal(charge.charge.state, 'LOCKED')
  assert.ok(charge.lock?.partner_ref.startsWith('SANDBOX-'))
  assert.equal(charge.charge.fee_paise, 0)

  const released = finalizeLock(charge.lock!.id, 'release', 'proof verified')
  assert.equal(released.lock.state, 'RELEASED')
  assert.ok(released.settlement?.rail_ref.startsWith('SANDBOX-'))
  assert.ok(verifyReceipt(released.receipt!.id).ok)

  const revocationFields = { mandate_id: child.id, nonce: 'r-' + randomUUID(), created_at: Date.now(), revoked_by: payer.id }
  const revocation = revokeMandate(child.id, {
    ...revocationFields,
    signature: signFields(DOMAIN.revocation, revocationFields, payer.keys.privateKeyB64),
  })
  assert.ok(revocation.affected.includes(child.id))
  assert.equal(getMandate(child.id).state, 'REVOKED')

  assert.throws(
    () => attemptCharge(chargeInput(child.id, agent, { invoice_hash: invoiceHash })),
    (error: any) => error instanceof AppError && error.code === 'MANDATE_INACTIVE',
  )
  assert.equal(verifyChains().ok, true)
})

test('missing attestation declines the charge without creating a lock', () => {
  const payer = actor('payer', 'payer')
  const attestor = actor('attestor', 'attestor')
  const mandate = rootMandate(payer, [{ type: 'invoice_hash_match', attestor: attestor.id }])
  const result = attemptCharge(chargeInput(mandate.id, payer))
  assert.equal(result.charge.state, 'DECLINED')
  assert.match(result.charge.reason, /missing invoice_hash_match/)
  assert.equal(result.lock, null)
})

test('caps, idempotency and rail fee policy', () => {
  const payer = actor('payer', 'payer')
  const mandate = rootMandate(payer)

  assert.throws(
    () => attemptCharge(chargeInput(mandate.id, payer, { amount_paise: 600_000 })),
    (error: any) => error instanceof AppError && error.code === 'CAP_VIOLATION',
  )

  const input = chargeInput(mandate.id, payer)
  const first = attemptCharge(input)
  assert.equal(first.charge.state, 'SETTLED')
  const replay = attemptCharge(input)
  assert.equal(replay.replayed, true)
  assert.equal(replay.charge.id, first.charge.id)

  const feeByRail = Object.fromEntries(rails().map((rail) => [rail.id, rail.fee_paise]))
  assert.equal(feeByRail.upi, 0)
  assert.ok(feeByRail.card > 0)
  assert.equal(first.charge.fee_paise, 0)
})

test('HTTP surface: health, demo, admin auth and CSV export', async () => {
  process.env.AMANAT_PORT = '0'
  process.env.AMANAT_ADMIN_TOKEN = 'test-admin-token'
  const { createServer } = await import('../src/app.ts')
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}`

  try {
    const health = await fetch(`${base}/health`).then((r) => r.json())
    assert.equal(health.status, 'ok')
    assert.equal(health.real_money, false)

    const meta = await fetch(`${base}/api/meta`).then((r) => r.json())
    assert.equal(meta.phase, 'sandbox')

    const unauthorized = await fetch(`${base}/api/admin/overview`)
    assert.equal(unauthorized.status, 401)

    const overview = await fetch(`${base}/api/admin/overview`, { headers: { 'x-admin-token': 'test-admin-token' } }).then((r) => r.json())
    assert.ok(overview.settled_charges >= 0)

    const demo = await fetch(`${base}/api/demo/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.json())
    assert.equal(demo.receipt_verified, true)
    assert.equal(demo.post_revocation_decision, 'DECLINED_MANDATE_INACTIVE')
    assert.equal(demo.chains.ok, true)

    const csv = await fetch(`${base}/api/admin/export/charges?token=test-admin-token`)
    assert.equal(csv.status, 200)
    assert.match(csv.headers.get('content-type') || '', /text\/csv/)

    const disclosure = await fetch(`${base}/api/receipts/${demo.receipt_id}/disclose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reveal: ['rail'], holder: 'verifier-' + demo.demo_id }),
    }).then((r) => r.json())
    const disclosureCheck = await fetch(`${base}/api/disclosures/${disclosure.id}/verify`).then((r) => r.json())
    assert.equal(disclosureCheck.ok, true)
    assert.deepEqual(Object.keys(disclosureCheck.revealed), ['rail'])
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})

test('selective disclosure reveals only chosen receipt fields', () => {
  const payer = actor('payer', 'payer')
  const mandate = rootMandate(payer)
  const charge = attemptCharge(chargeInput(mandate.id, payer))
  assert.ok(charge.receipt)

  const disclosure = createDisclosure(charge.receipt!.id, ['rail', 'created_at'], payer.id)
  const check = verifyDisclosure(disclosure.id)
  assert.equal(check.ok, true)
  assert.deepEqual(Object.keys(check.revealed).sort(), ['created_at', 'rail'])
  assert.equal(check.revealed.rail, 'upi')
  assert.ok(!('amount_paise' in check.revealed))
  assert.equal(check.fields.receipt_bound, true)
  assert.throws(
    () => createDisclosure(charge.receipt!.id, ['secret'], payer.id),
    (error: any) => error instanceof AppError,
  )
})

test('additional condition types: allowlist, minimum amount and geofence', () => {
  const payer = actor('payer', 'payer')

  const allowlistMandate = rootMandate(payer, [
    { type: 'payee_allowlist', allowed: ['gig:allowed'] },
  ])
  const blocked = attemptCharge(chargeInput(allowlistMandate.id, payer, { payee: 'gig:blocked' }))
  assert.equal(blocked.charge.state, 'DECLINED')
  assert.match(blocked.charge.reason, /payee not in allowlist/)

  const minimumMandate = rootMandate(payer, [{ type: 'min_amount', min_paise: 200_000 }])
  const tooSmall = attemptCharge(chargeInput(minimumMandate.id, payer, { amount_paise: 150_000 }))
  assert.equal(tooSmall.charge.state, 'DECLINED')
  assert.match(tooSmall.charge.reason, /below minimum/)

  const windowMandate = rootMandate(payer, [
    { type: 'time_window', start_ms: Date.now() - 10_000, end_ms: Date.now() + 60_000 },
  ])
  assert.equal(attemptCharge(chargeInput(windowMandate.id, payer)).charge.state, 'SETTLED')

  const geoCondition = {
    type: 'geo_fence',
    attestor: 'geo',
    lat: 28.6139,
    lng: 77.209,
    radius_m: 500,
  }
  const near = evaluateConditions(
    { conditions: [geoCondition] },
    { amount_paise: 100, payee: 'x' },
    [{ attestor_id: 'geo', claim_type: 'geo_fence', payload_json: JSON.stringify({ lat: 28.6141, lng: 77.2092 }) }],
  )
  const far = evaluateConditions(
    { conditions: [geoCondition] },
    { amount_paise: 100, payee: 'x' },
    [{ attestor_id: 'geo', claim_type: 'geo_fence', payload_json: JSON.stringify({ lat: 19.076, lng: 72.8777 }) }],
  )
  assert.deepEqual(near, [])
  assert.match(far[0], /geofence/)
})
