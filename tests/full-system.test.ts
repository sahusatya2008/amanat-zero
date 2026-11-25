import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { DOMAIN, generateKeypair, hashId, sha256, signFields } from '../src/crypto.ts'
import {
  AppError,
  attemptCharge,
  chargeDetail,
  createEmandate,
  createMandate,
  getEmandate,
  isPeakHour,
  killSwitchOn,
  processPartnerWebhook,
  registerPrincipal,
  setEmandateState,
  setKillSwitch,
} from '../src/core.ts'
import {
  decideDispute,
  getDispute,
  openDispute,
  runReconciliation,
  verifyReconciliation,
} from '../src/assurance.ts'
import {
  createPrivacyNotice,
  getPrivacyConsent,
  recordPrivacyConsent,
  withdrawPrivacyConsent,
} from '../src/privacy.ts'

function actor(prefix: string, type: string, trust_domain?: string) {
  const id = `${prefix}_${randomUUID().slice(0, 8)}`
  const keys = generateKeypair()
  registerPrincipal({
    id,
    type,
    public_key: keys.publicKeyB64,
    ...(trust_domain ? { trust_domain } : {}),
  })
  return { id, keys }
}

function mandateFor(payer: ReturnType<typeof actor>) {
  const fields = {
    v: 1,
    kind: 'amanat-mandate',
    payer: payer.id,
    agent_id: null,
    parent_id: null,
    payee_scope: { type: 'any' },
    per_txn_cap_paise: 500_000,
    total_cap_paise: 1_000_000,
    valid_until: Date.now() + 3_600_000,
    conditions: [],
    delegable: false,
    version: 1,
    nonce: 'm-' + randomUUID(),
    created_at: Date.now(),
  }
  return createMandate({
    ...fields,
    id: hashId(DOMAIN.mandate, fields),
    sig: signFields(DOMAIN.mandate, fields, payer.keys.privateKeyB64),
  })
}

function signedCharge(mandateId: string, payer: ReturnType<typeof actor>, extra: any = {}) {
  const { hold, ...signedExtra } = extra
  const fields = {
    mandate_id: mandateId,
    amount_paise: 150_000,
    payee: 'gig:worker',
    rail: 'upi',
    invoice_hash: sha256('full-system-' + randomUUID()),
    nonce: 'n-' + randomUUID(),
    idempotency_key: 'i-' + randomUUID(),
    ...signedExtra,
  }
  return {
    ...fields,
    ...(hold !== undefined ? { hold } : {}),
    caller: payer.id,
    caller_sig: signFields(DOMAIN.charge, fields, payer.keys.privateKeyB64),
  }
}

test('UPI Autopay eMandate: narrow cap, activation, retry limit, peak policy, signed webhook', () => {
  const payer = actor('payer', 'payer')
  const partner = actor('partner', 'partner')
  const mandate = mandateFor(payer)

  const createFields = {
    action: 'CREATE',
    mandate_id: mandate.id,
    amount_cap_paise: 200_000,
    valid_until: mandate.mandate.valid_until - 1000,
    frequency: 'AS_PER_MANDATE',
    nonce: 'em-' + randomUUID(),
    created_at: Date.now(),
  }
  const emandate = createEmandate({
    ...createFields,
    id: hashId(DOMAIN.emandate, createFields),
    sig: signFields(DOMAIN.emandate, createFields, payer.keys.privateKeyB64),
  })
  assert.equal(emandate.state, 'REGISTERED')
  assert.ok(emandate.partner_ref.startsWith('SANDBOX-EMANDATE-'))
  assert.throws(
    () => attemptCharge(signedCharge(mandate.id, payer, { user_initiated: true })),
    (error: any) => error instanceof AppError && error.code === 'EMANDATE_INACTIVE',
  )

  const stateFields = {
    action: 'STATE',
    emandate_id: emandate.id,
    state: 'ACTIVE',
    nonce: 'em-activate-' + randomUUID(),
    created_at: Date.now(),
    actor: payer.id,
  }
  const activated = setEmandateState(emandate.id, {
    ...stateFields,
    signature: signFields(DOMAIN.emandate, stateFields, payer.keys.privateKeyB64),
  })
  assert.equal(activated.state, 'ACTIVE')
  assert.equal(getEmandate(emandate.id).state, 'ACTIVE')

  for (let i = 0; i < 4; i++) {
    const result = attemptCharge(
      signedCharge(mandate.id, payer, { user_initiated: true, sequence_num: 1, hold: true }),
    )
    assert.equal(result.charge.state, 'LOCKED')
  }
  assert.throws(
    () => attemptCharge(signedCharge(mandate.id, payer, { user_initiated: true, sequence_num: 1, hold: true })),
    (error: any) => error instanceof AppError && error.code === 'RETRY_LIMIT',
  )
  assert.equal(getEmandate(emandate.id).attempt_count, 4)

  assert.equal(isPeakHour(Date.parse('2026-01-01T04:30:00Z')), true) // 10:00 IST
  assert.equal(isPeakHour(Date.parse('2026-01-01T08:00:00Z')), false) // 13:30 IST

  const identityFields = {
    event_type: 'emandate.state',
    payload: { partner_ref: emandate.partner_ref, state: 'PAUSED' },
    signer: partner.id,
    received_at: Date.now(),
  }
  const signedWebhookFields = { id: hashId(DOMAIN.webhook, identityFields), ...identityFields }
  const webhook = processPartnerWebhook({
    ...signedWebhookFields,
    signature: signFields(DOMAIN.webhook, signedWebhookFields, partner.keys.privateKeyB64),
  })
  assert.equal(webhook.decision, 'EMANDATE_UPDATED')
  assert.equal(getEmandate(emandate.id).state, 'PAUSED')
  const duplicate = processPartnerWebhook({
    ...signedWebhookFields,
    signature: signFields(DOMAIN.webhook, signedWebhookFields, partner.keys.privateKeyB64),
  })
  assert.equal(duplicate.duplicate, true)
})

test('dispute arbitration refunds the settlement and reconciliation report is signed', () => {
  const payer = actor('payer', 'payer')
  const arbiter = actor('arbiter', 'attestor', 'arbiter')
  const mandate = mandateFor(payer)
  const charge = attemptCharge(signedCharge(mandate.id, payer))
  assert.equal(charge.charge.state, 'SETTLED')
  const settlement = chargeDetail(charge.charge.id).settlement

  const disputeFields = {
    settlement_id: settlement.id,
    opened_by: payer.id,
    reason: 'service not delivered',
    nonce: 'disp-' + randomUUID(),
    created_at: Date.now(),
  }
  const dispute = openDispute({
    ...disputeFields,
    signature: signFields(DOMAIN.dispute, disputeFields, payer.keys.privateKeyB64),
  })
  assert.equal(dispute.state, 'OPEN')
  assert.match(dispute.evidence_hash, /^[a-f0-9]{64}$/)

  const decisionFields = {
    dispute_id: dispute.id,
    decision: 'REFUND',
    decided_by: arbiter.id,
    reason: 'attestations insufficient',
    nonce: 'dec-' + randomUUID(),
    created_at: Date.now(),
  }
  const decided = decideDispute({
    ...decisionFields,
    signature: signFields(DOMAIN.dispute, decisionFields, arbiter.keys.privateKeyB64),
  })
  assert.equal(decided.funds_action, 'REFUNDED')
  assert.equal(getDispute(dispute.id).state, 'DECIDED')
  assert.equal(chargeDetail(charge.charge.id).settlement.state, 'REFUNDED')

  const report = runReconciliation({
    period: 'test-' + randomUUID(),
    partner_lines: [{ partner_ref: settlement.rail_ref, amount_paise: settlement.amount_paise }],
  })
  assert.ok(Array.isArray(report.breaks))
  assert.equal(verifyReconciliation(report.id).ok, true)
})

test('DPDP consent withdrawal suspends mandates; kill switch blocks all charges', () => {
  const payer = actor('payer', 'payer')
  const notice = createPrivacyNotice({
    text: 'Amanat sandbox uses signed mandate data to demonstrate conditional payments.',
    purposes: ['mandate_execution', 'receipt_verification'],
    retention_days: 365,
    actor: 'test',
  })
  const consentFields = {
    principal_id: payer.id,
    notice_id: notice.id,
    purposes: ['mandate_execution'],
    nonce: 'pc-' + randomUUID(),
    created_at: Date.now(),
  }
  const consent = recordPrivacyConsent({
    ...consentFields,
    signature: signFields(DOMAIN.privacy, consentFields, payer.keys.privateKeyB64),
  })
  assert.equal(consent.state, 'ACTIVE')
  const mandate = mandateFor(payer)

  const withdrawFields = {
    consent_id: consent.id,
    principal_id: payer.id,
    nonce: 'pw-' + randomUUID(),
    created_at: Date.now(),
  }
  const withdrawn = withdrawPrivacyConsent({
    ...withdrawFields,
    signature: signFields(DOMAIN.privacy, withdrawFields, payer.keys.privateKeyB64),
  })
  assert.ok(withdrawn.mandates_suspended >= 1)
  assert.equal(getPrivacyConsent(consent.id).state, 'WITHDRAWN')

  const freshMandate = mandateFor(payer)
  assert.equal(setKillSwitch(true, 'test').kill_switch, 'ON')
  assert.equal(killSwitchOn(), true)
  assert.throws(
    () => attemptCharge(signedCharge(freshMandate.id, payer)),
    (error: any) => error instanceof AppError && error.code === 'RAILS_DISABLED',
  )
  assert.equal(setKillSwitch(false, 'test').kill_switch, 'OFF')
})

test('HTTP surface exposes Autopay, disputes, reconciliation, privacy and security controls', async () => {
  process.env.AMANAT_PORT = '0'
  process.env.AMANAT_ADMIN_TOKEN = 'test-admin-token'
  const { createServer } = await import('../src/app.ts')
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}`
  const admin = { 'x-admin-token': 'test-admin-token' }

  try {
    const endpoints = [
      '/api/emandates',
      '/api/disputes',
      '/api/reconciliation',
      '/api/privacy/notices',
      '/api/privacy/rights',
    ]
    for (const endpoint of endpoints) {
      const response = await fetch(base + endpoint)
      assert.equal(response.status, 200, endpoint)
      assert.ok(Array.isArray(await response.json()), endpoint)
    }
    const security = await fetch(base + '/api/admin/security', { headers: admin }).then((r) => r.json())
    assert.equal(security.kill_switch, 'OFF')
    assert.deepEqual(security.peak_hour_policy.blocked_windows, ['10:00-13:00', '17:00-21:30'])
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})
