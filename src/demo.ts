import { randomUUID } from 'node:crypto'
import { DOMAIN, generateKeypair, hashId, publicFromPrivate, sha256, signFields } from './crypto.ts'
import { AppError, finalizeLock, registerAttestation, registerPrincipal, attemptCharge, createChildMandate, createMandate, revokeMandate, verifyReceipt, verifyChains } from './core.ts'

/** Runs the complete Amanat Zero journey with freshly generated sandbox keys. No real money. */
export function runDemo() {
  const suffix = randomUUID().slice(0, 8)
  const ids = {
    payer: `payer_${suffix}`,
    agent: `agent_${suffix}`,
    payee: `merchant_${suffix}`,
    invoiceAttestor: `invoice_attestor_${suffix}`,
    courier: `courier_${suffix}`,
  }
  const keys = {
    payer: generateKeypair(),
    agent: generateKeypair(),
    payee: generateKeypair(),
    invoice: generateKeypair(),
    courier: generateKeypair(),
  }

  registerPrincipal({ id: ids.payer, type: 'payer', public_key: keys.payer.publicKeyB64 })
  registerPrincipal({ id: ids.agent, type: 'agent', public_key: keys.agent.publicKeyB64 })
  registerPrincipal({ id: ids.payee, type: 'payee', public_key: keys.payee.publicKeyB64 })
  registerPrincipal({ id: ids.invoiceAttestor, type: 'attestor', public_key: keys.invoice.publicKeyB64, trust_domain: 'invoicing' })
  registerPrincipal({ id: ids.courier, type: 'attestor', public_key: keys.courier.publicKeyB64, trust_domain: 'logistics' })

  const invoiceHash = sha256('invoice-' + suffix)
  const validUntil = Date.now() + 3_600_000
  const conditions = [
    { type: 'invoice_hash_match', attestor: ids.invoiceAttestor },
    { type: 'delivery_confirmation', attestor: ids.courier },
  ]

  const rootFields = {
    v: 1,
    kind: 'amanat-mandate',
    payer: ids.payer,
    agent_id: null,
    parent_id: null,
    payee_scope: { type: 'category', value: 'gig' },
    per_txn_cap_paise: 500_000,
    total_cap_paise: 1_000_000,
    valid_until: validUntil,
    conditions,
    delegable: true,
    version: 1,
    nonce: 'root-' + suffix,
    created_at: Date.now(),
  }
  const rootId = hashId(DOMAIN.mandate, rootFields)
  const root = createMandate({ ...rootFields, id: rootId, sig: signFields(DOMAIN.mandate, rootFields, keys.payer.privateKeyB64) })

  const childFields = {
    v: 1,
    kind: 'amanat-mandate',
    payer: ids.payer,
    agent_id: ids.agent,
    parent_id: root.id,
    payee_scope: { type: 'specific', value: 'gig:delivery-partner' },
    per_txn_cap_paise: 200_000,
    total_cap_paise: 400_000,
    valid_until: validUntil - 1000,
    conditions,
    delegable: false,
    version: 1,
    nonce: 'child-' + suffix,
    created_at: Date.now(),
  }
  const childId = hashId(DOMAIN.mandate, childFields)
  const child = createChildMandate({ ...childFields, id: childId, sig: signFields(DOMAIN.mandate, childFields, keys.payer.privateKeyB64) })

  const invoiceFields = {
    v: 1,
    kind: 'amanat-attestation',
    attestor_id: ids.invoiceAttestor,
    claim_type: 'invoice_hash_match',
    subject_ref: invoiceHash,
    payload: { hash: invoiceHash, amount_paise: 150_000 },
    created_at: Date.now(),
    nonce: 'invoice-att-' + suffix,
  }
  const invoiceAttestation = registerAttestation({ ...invoiceFields, id: hashId(DOMAIN.attestation, invoiceFields), sig: signFields(DOMAIN.attestation, invoiceFields, keys.invoice.privateKeyB64) })

  const deliveryFields = {
    v: 1,
    kind: 'amanat-attestation',
    attestor_id: ids.courier,
    claim_type: 'delivery_confirmation',
    subject_ref: invoiceHash,
    payload: { status: 'DELIVERED' },
    created_at: Date.now(),
    nonce: 'delivery-att-' + suffix,
  }
  const deliveryAttestation = registerAttestation({ ...deliveryFields, id: hashId(DOMAIN.attestation, deliveryFields), sig: signFields(DOMAIN.attestation, deliveryFields, keys.courier.privateKeyB64) })

  const chargeFields = {
    mandate_id: child.id,
    amount_paise: 150_000,
    payee: 'gig:delivery-partner',
    rail: 'upi',
    invoice_hash: invoiceHash,
    nonce: 'charge-' + suffix,
    idempotency_key: 'idem-' + suffix,
  }
  const charge = attemptCharge({
    ...chargeFields,
    attestation_ids: [invoiceAttestation.id, deliveryAttestation.id],
    hold: true,
    caller: ids.agent,
    caller_sig: signFields(DOMAIN.charge, chargeFields, keys.agent.privateKeyB64),
  })

  const released = charge.lock ? finalizeLock(charge.lock.id, 'release', 'both attestations verified') : null
  const receiptCheck = released?.receipt ? verifyReceipt(released.receipt.id) : { ok: false }

  const revocationFields = { mandate_id: child.id, nonce: 'revoke-' + suffix, created_at: Date.now(), revoked_by: ids.payer }
  const revocation = revokeMandate(child.id, {
    ...revocationFields,
    signature: signFields(DOMAIN.revocation, revocationFields, keys.payer.privateKeyB64),
  })

  let postRevocationDecision = 'CHARGE_ATTEMPTED'
  try {
    attemptCharge({
      mandate_id: child.id,
      amount_paise: 10_000,
      payee: 'gig:delivery-partner',
      rail: 'upi',
      invoice_hash: invoiceHash,
      nonce: 'after-revoke-' + suffix,
      idempotency_key: 'idem-after-' + suffix,
      attestation_ids: [invoiceAttestation.id, deliveryAttestation.id],
      caller: ids.agent,
      caller_sig: signFields(
        DOMAIN.charge,
        { mandate_id: child.id, amount_paise: 10_000, payee: 'gig:delivery-partner', rail: 'upi', invoice_hash: invoiceHash, nonce: 'after-revoke-' + suffix, idempotency_key: 'idem-after-' + suffix },
        keys.agent.privateKeyB64,
      ),
    })
    postRevocationDecision = 'UNEXPECTEDLY_ACCEPTED'
  } catch (error) {
    if (error instanceof AppError && error.code === 'MANDATE_INACTIVE') {
      postRevocationDecision = 'DECLINED_MANDATE_INACTIVE'
    } else {
      throw error
    }
  }

  return {
    demo_id: suffix,
    principals: ids,
    root_mandate_id: root.id,
    child_mandate_id: child.id,
    attestation_ids: [invoiceAttestation.id, deliveryAttestation.id],
    charge_id: charge.charge.id,
    charge_state: released ? 'SETTLED' : charge.charge.state,
    lock_state: released?.lock?.state ?? charge.lock?.state ?? null,
    settlement_rail_ref: released?.settlement?.rail_ref ?? null,
    fee_paise: charge.charge.fee_paise,
    receipt_id: released?.receipt?.id ?? null,
    receipt_verified: receiptCheck.ok,
    revocation_id: revocation.id,
    revocation_affected: revocation.affected,
    post_revocation_decision: postRevocationDecision,
    chains: verifyChains(),
    public_keys: {
      payer: keys.payer.publicKeyB64,
      agent: keys.agent.publicKeyB64,
    },
    key_fingerprints: {
      payer: sha256(keys.payer.publicKeyB64).slice(0, 16),
      agent: sha256(keys.agent.publicKeyB64).slice(0, 16),
    },
    notice: 'Sandbox only. No real money. Rail references are prefixed SANDBOX-.',
  }
}
