import { createPublicKey, randomUUID } from 'node:crypto'
import {
  canonical,
  DOMAIN,
  generateKeypair,
  hashId,
  keyId,
  publicFromPrivate,
  sha256,
  signFields,
  verifyFields,
} from './crypto.ts'
import { many, one, run } from './db.ts'

export class AppError extends Error {
  status: number
  code: string
  constructor(message: string, status = 400, code = 'BAD_REQUEST') {
    super(message)
    this.status = status
    this.code = code
  }
}

/** `fee_paise` is the Amanat platform fee only, never partner/rail MDR. */
export const RAILS = [
  {
    id: 'upi',
    label: 'UPI / UPI Autopay (0% Amanat fee)',
    fee_paise: 0,
    zero_fee: true,
    settlement: 'INSTANT',
    real: false,
    fee_note: 'NPCI/partner MDR on select P2M transactions is disclosed separately when live; implementation date pending as of 25 Nov 2026.',
  },
  { id: 'card', label: 'Cards (partner, later)', fee_paise: 200, zero_fee: false, settlement: 'SIMULATED', real: false, fee_note: 'Partner MDR/tokenisation costs apply.' },
  { id: 'netbanking', label: 'Netbanking (aggregator, later)', fee_paise: 100, zero_fee: false, settlement: 'SIMULATED', real: false, fee_note: 'Partner costs apply.' },
  { id: 'wallet', label: 'Wallet (PPI partner, later)', fee_paise: 150, zero_fee: false, settlement: 'SIMULATED', real: false, fee_note: 'PPI partner costs apply.' },
]

export function rails() {
  return RAILS
}

function serverPrivateKey(): string {
  const existing = one<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'server_private_key')
  if (existing) return existing.value
  const generated = generateKeypair()
  run('INSERT INTO meta(key, value) VALUES(?, ?)', 'server_private_key', generated.privateKeyB64)
  run('INSERT INTO meta(key, value) VALUES(?, ?)', 'server_public_key', generated.publicKeyB64)
  return generated.privateKeyB64
}

function serverPublicKey(): string {
  return publicFromPrivate(serverPrivateKey())
}

export function signAsServer(domain: string, fields: any): string {
  return signFields(domain, fields, serverPrivateKey())
}

export function verifyAsServer(domain: string, fields: any, signature: string): boolean {
  return verifyFields(domain, fields, signature, serverPublicKey())
}

function lastHash(table: 'consent_events' | 'audit_events'): string {
  const row = one<{ hash: string }>(`SELECT hash FROM ${table} ORDER BY seq DESC LIMIT 1`)
  return row?.hash ?? 'GENESIS'
}

export function appendConsent(actor: string, action: string, target: string, payload: any) {
  const ts = Date.now()
  const prevHash = lastHash('consent_events')
  const payloadHash = sha256(canonical(payload))
  const hash = sha256(`${prevHash}|${payloadHash}|${ts}|${actor}|${action}|${target}`)
  run(
    'INSERT INTO consent_events(ts, actor, action, target, payload_hash, prev_hash, hash) VALUES(?,?,?,?,?,?,?)',
    ts,
    actor,
    action,
    target,
    payloadHash,
    prevHash,
    hash,
  )
  return { prev_hash: prevHash, hash }
}

export function appendAudit(actor: string, action: string, target: string, meta: any) {
  const ts = Date.now()
  const prevHash = lastHash('audit_events')
  const metaJson = canonical(meta)
  const payloadHash = sha256(metaJson)
  const hash = sha256(`${prevHash}|${payloadHash}|${ts}|${actor}|${action}|${target}`)
  run(
    'INSERT INTO audit_events(ts, actor, action, target, meta_json, payload_hash, prev_hash, hash) VALUES(?,?,?,?,?,?,?,?)',
    ts,
    actor,
    action,
    target,
    metaJson,
    payloadHash,
    prevHash,
    hash,
  )
  return { prev_hash: prevHash, hash }
}

export function verifyChains() {
  const report: any = { ok: true, chains: {} }
  for (const [table, isAudit] of [
    ['consent_events', false],
    ['audit_events', true],
  ] as const) {
    const rows = many<any>(`SELECT * FROM ${table} ORDER BY seq ASC`)
    let previous = 'GENESIS'
    let firstError: any = null
    for (const row of rows) {
      const payloadHash = isAudit ? sha256(row.meta_json) : row.payload_hash
      const expected = sha256(
        `${previous}|${payloadHash}|${row.ts}|${row.actor}|${row.action}|${row.target}`,
      )
      if (row.prev_hash !== previous || row.hash !== expected) {
        firstError = { seq: row.seq, expected, found: row.hash }
        break
      }
      previous = row.hash
    }
    report.chains[table] = { ok: !firstError, checked: rows.length, firstError }
    if (firstError) report.ok = false
  }
  return report
}

function assertPublicKey(publicKeyB64: string) {
  try {
    createPublicKey({
      key: Buffer.from(publicKeyB64, 'base64'),
      format: 'der',
      type: 'spki',
    })
  } catch {
    throw new AppError('invalid public key', 400, 'INVALID_KEY')
  }
}

export function registerPrincipal(input: any) {
  const { id, type, public_key, trust_domain } = input ?? {}
  if (!id || !type || !public_key) throw new AppError('id, type and public_key are required')
  assertPublicKey(public_key)
  const ts = Date.now()
  run(
    `INSERT INTO principals(id, type, public_key, key_id, status, created_at)
     VALUES(?,?,?,?, 'ACTIVE', ?)
     ON CONFLICT(id) DO UPDATE SET type=excluded.type, public_key=excluded.public_key,
       key_id=excluded.key_id, status='ACTIVE'`,
    id,
    type,
    public_key,
    keyId(public_key),
    ts,
  )
  if (type === 'attestor') {
    run(
      `INSERT INTO attestors(id, public_key, trust_domain, status) VALUES(?,?,?,'ACTIVE')
       ON CONFLICT(id) DO UPDATE SET public_key=excluded.public_key,
       trust_domain=excluded.trust_domain, status='ACTIVE'`,
      id,
      public_key,
      trust_domain || 'sandbox',
    )
  }
  appendAudit('system', 'principal_registered', id, { type, key_id: keyId(public_key) })
  return getPrincipal(id)
}

export function getPrincipal(id: string) {
  const row = one<any>('SELECT id, type, key_id, status, created_at FROM principals WHERE id = ?', id)
  if (!row) throw new AppError('principal not found', 404, 'NOT_FOUND')
  return row
}

export function principalPublicKey(id: string): string | null {
  return one<{ public_key: string }>('SELECT public_key FROM principals WHERE id = ?', id)?.public_key ?? null
}

function validateMandateFields(fields: any) {
  if (fields.kind !== 'amanat-mandate' || fields.v !== 1) {
    throw new AppError('unsupported mandate kind or version', 400, 'INVALID_MANDATE')
  }
  if (!fields.payer || !fields.payee_scope) throw new AppError('payer and payee_scope are required')
  if (!Number.isInteger(fields.per_txn_cap_paise) || fields.per_txn_cap_paise <= 0) {
    throw new AppError('per_txn_cap_paise must be a positive integer')
  }
  if (!Number.isInteger(fields.total_cap_paise) || fields.total_cap_paise < fields.per_txn_cap_paise) {
    throw new AppError('total_cap_paise must be at least per_txn_cap_paise')
  }
  if (!Number.isInteger(fields.valid_until) || fields.valid_until <= Date.now()) {
    throw new AppError('valid_until must be a future millisecond timestamp')
  }
  if (!Array.isArray(fields.conditions)) throw new AppError('conditions must be an array')
  if (!fields.nonce || !Number.isInteger(fields.created_at)) throw new AppError('nonce and created_at are required')
}

export function createMandate(input: any) {
  const { id, sig, ...fields } = input ?? {}
  if (!id || !sig) throw new AppError('id and sig are required')
  validateMandateFields(fields)
  const expectedId = hashId(DOMAIN.mandate, fields)
  if (expectedId !== id) throw new AppError('mandate id does not match canonical payload', 400, 'ID_MISMATCH')
  const payerKey = principalPublicKey(fields.payer)
  if (!payerKey) throw new AppError('payer is not registered', 404, 'UNKNOWN_PAYER')
  if (!verifyFields(DOMAIN.mandate, fields, sig, payerKey)) {
    throw new AppError('invalid mandate signature', 401, 'BAD_SIGNATURE')
  }
  run(
    `INSERT INTO mandates(id, payer_id, agent_id, parent_id, canonical_json, signature, state, version, created_at)
     VALUES(?,?,?,?,?,?,'ACTIVE',?,?)`,
    id,
    fields.payer,
    fields.agent_id ?? null,
    fields.parent_id ?? null,
    canonical(fields),
    sig,
    fields.version ?? 1,
    fields.created_at,
  )
  appendConsent(fields.payer, 'mandate_created', id, {
    caps: [fields.per_txn_cap_paise, fields.total_cap_paise],
    conditions: fields.conditions,
  })
  appendAudit(fields.payer, 'mandate_created', id, { parent_id: fields.parent_id ?? null })
  return getMandate(id)
}

export function createChildMandate(input: any) {
  const { id, sig, ...fields } = input ?? {}
  if (!fields.parent_id) throw new AppError('parent_id is required for a child mandate')
  const parentRow = one<any>('SELECT * FROM mandates WHERE id = ?', fields.parent_id)
  if (!parentRow) throw new AppError('parent mandate not found', 404)
  if (parentRow.state !== 'ACTIVE') throw new AppError('parent mandate is not active', 403)
  const parent = JSON.parse(parentRow.canonical_json)
  if (parent.delegable !== true) throw new AppError('parent mandate is not delegable', 403)
  if (fields.payer !== parent.payer) throw new AppError('child payer must match parent payer')
  if (!fields.agent_id) throw new AppError('agent_id is required for a child mandate')
  const agent = one<any>("SELECT * FROM principals WHERE id = ? AND type = 'agent'", fields.agent_id)
  if (!agent) throw new AppError('agent is not registered', 404)
  if (fields.per_txn_cap_paise > parent.per_txn_cap_paise) throw new AppError('child per-txn cap exceeds parent')
  if (fields.total_cap_paise > parent.total_cap_paise) throw new AppError('child total cap exceeds parent')
  if (fields.valid_until > parent.valid_until) throw new AppError('child expiry exceeds parent')
  const parentConditions = new Set(parent.conditions.map((c: any) => `${c.attestor}|${c.type}`))
  for (const c of fields.conditions ?? []) {
    if (!parentConditions.has(`${c.attestor}|${c.type}`)) {
      throw new AppError('child introduced a condition absent from parent')
    }
  }
  return createMandate({ id, sig, ...fields })
}

export function getMandate(id: string) {
  const row = one<any>('SELECT * FROM mandates WHERE id = ?', id)
  if (!row) throw new AppError('mandate not found', 404, 'NOT_FOUND')
  return { ...row, mandate: JSON.parse(row.canonical_json) }
}

export function listMandates() {
  return many<any>('SELECT id, payer_id, agent_id, parent_id, state, version, created_at FROM mandates ORDER BY created_at DESC')
}

export function setMandateState(id: string, state: 'ACTIVE' | 'SUSPENDED', actor: string) {
  const row = getMandate(id)
  if (actor !== row.payer_id) throw new AppError('only the payer may change mandate state', 403)
  if (!['ACTIVE', 'SUSPENDED'].includes(row.state)) throw new AppError('mandate cannot be resumed', 409)
  run('UPDATE mandates SET state = ? WHERE id = ?', state, id)
  appendConsent(actor, state === 'ACTIVE' ? 'mandate_resumed' : 'mandate_suspended', id, {})
  appendAudit(actor, 'mandate_state_changed', id, { state })
  return getMandate(id)
}

export function registerAttestation(input: any) {
  const { id, sig, ...fields } = input ?? {}
  if (!id || !sig) throw new AppError('id and sig are required')
  if (fields.kind !== 'amanat-attestation' || fields.v !== 1) throw new AppError('unsupported attestation')
  const expectedId = hashId(DOMAIN.attestation, fields)
  if (expectedId !== id) throw new AppError('attestation id mismatch', 400, 'ID_MISMATCH')
  const attestor = one<any>("SELECT * FROM attestors WHERE id = ? AND status = 'ACTIVE'", fields.attestor_id)
  if (!attestor) throw new AppError('attestor is not registered', 404, 'UNKNOWN_ATTESTOR')
  if (!verifyFields(DOMAIN.attestation, fields, sig, attestor.public_key)) {
    throw new AppError('invalid attestation signature', 401, 'BAD_SIGNATURE')
  }
  run(
    `INSERT INTO attestations(id, attestor_id, claim_type, subject_ref, payload_json, signature, created_at)
     VALUES(?,?,?,?,?,?,?)`,
    id,
    fields.attestor_id,
    fields.claim_type,
    fields.subject_ref,
    canonical(fields.payload ?? {}),
    sig,
    fields.created_at,
  )
  appendAudit(fields.attestor_id, 'attestation_registered', id, {
    claim_type: fields.claim_type,
    subject_ref: fields.subject_ref,
  })
  return getAttestation(id)
}

export function getAttestation(id: string) {
  const row = one<any>('SELECT * FROM attestations WHERE id = ?', id)
  if (!row) throw new AppError('attestation not found', 404)
  return { ...row, payload: JSON.parse(row.payload_json) }
}

function scopeAllows(scope: any, payee: string): boolean {
  if (!scope) return false
  if (scope.type === 'any') return true
  if (scope.type === 'specific') return scope.value === payee
  if (scope.type === 'category') return payee === scope.value || payee.startsWith(scope.value + ':')
  return false
}

function distanceMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = toRad(bLat - aLat)
  const dLng = toRad(bLng - aLng)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h))
}

/** Evaluates every supported condition from signed attestations and charge facts. */
export function evaluateConditions(
  mandate: any,
  charge: { amount_paise: number; payee: string; invoice_hash?: string },
  provided: any[],
): string[] {
  const failures: string[] = []
  for (const condition of mandate.conditions ?? []) {
    const claimType = condition.claim_type ?? condition.type
    const attestation = condition.attestor
      ? provided.find((a) => a.attestor_id === condition.attestor && a.claim_type === claimType)
      : provided.find((a) => a.claim_type === claimType)

    switch (condition.type) {
      case 'invoice_hash_match': {
        if (!attestation) {
          failures.push(`missing ${condition.type} from ${condition.attestor}`)
          break
        }
        const payload = JSON.parse(attestation.payload_json)
        if (payload.hash !== charge.invoice_hash) failures.push('invoice hash does not match attestation')
        break
      }
      case 'delivery_confirmation': {
        if (!attestation) {
          failures.push(`missing ${condition.type} from ${condition.attestor}`)
          break
        }
        if (attestation.subject_ref !== charge.invoice_hash) {
          failures.push('delivery attestation subject does not match invoice')
        }
        break
      }
      case 'attestation_required': {
        if (!attestation) failures.push(`missing ${claimType} attestation`)
        break
      }
      case 'min_amount': {
        if (charge.amount_paise < (condition.min_paise ?? 0)) {
          failures.push(`amount below minimum ${condition.min_paise} paise`)
        }
        break
      }
      case 'payee_allowlist': {
        if (!(condition.allowed ?? []).includes(charge.payee)) {
          failures.push('payee not in allowlist')
        }
        break
      }
      case 'time_window': {
        const now = Date.now()
        if (now < (condition.start_ms ?? 0) || now > (condition.end_ms ?? Number.MAX_SAFE_INTEGER)) {
          failures.push('charge outside allowed time window')
        }
        break
      }
      case 'geo_fence': {
        if (!attestation) {
          failures.push('missing geo_fence attestation')
          break
        }
        const payload = JSON.parse(attestation.payload_json)
        if (
          typeof payload.lat !== 'number' ||
          typeof payload.lng !== 'number' ||
          typeof condition.lat !== 'number' ||
          typeof condition.lng !== 'number' ||
          distanceMeters(payload.lat, payload.lng, condition.lat, condition.lng) > (condition.radius_m ?? 0)
        ) {
          failures.push('location outside allowed geofence')
        }
        break
      }
      default:
        failures.push(`unknown condition type: ${condition.type}`)
    }
  }
  return failures
}

function usedPaise(mandateId: string): number {
  const row = one<{ total: number }>('SELECT COALESCE(SUM(amount_paise),0) AS total FROM mandate_usage WHERE mandate_id = ?', mandateId)
  return row?.total ?? 0
}

export function chargeDetail(id: string) {
  const charge = one<any>('SELECT * FROM charges WHERE id = ?', id)
  if (!charge) throw new AppError('charge not found', 404)
  const lock = one<any>('SELECT * FROM escrow_locks WHERE charge_id = ? ORDER BY created_at DESC LIMIT 1', id)
  const settlement = lock ? one<any>('SELECT * FROM settlements WHERE lock_id = ?', lock.id) : null
  const receipt = settlement ? one<any>('SELECT * FROM receipts WHERE settlement_id = ?', settlement.id) : null
  return { charge, lock, settlement, receipt }
}

function createReceipt(settlement: any, charge: any, payerId: string) {
  const fields = {
    v: 1,
    kind: 'amanat-receipt',
    settlement_id: settlement.id,
    payer_id: payerId,
    payee: charge.payee,
    amount_paise: settlement.amount_paise,
    fee_paise: settlement.fee_paise,
    rail: charge.rail,
    created_at: settlement.created_at,
  }
  const id = hashId(DOMAIN.receipt, fields)
  const sig = signFields(DOMAIN.receipt, fields, serverPrivateKey())
  run(
    `INSERT INTO receipts(id, settlement_id, payer_id, payee, amount_paise, fee_paise, rail,
      canonical_json, signature, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    id,
    settlement.id,
    payerId,
    charge.payee,
    settlement.amount_paise,
    settlement.fee_paise,
    charge.rail,
    canonical(fields),
    sig,
    settlement.created_at,
  )
  return id
}

export function finalizeLock(lockId: string, action: 'release' | 'cancel', reason: string) {
  const lock = one<any>('SELECT * FROM escrow_locks WHERE id = ?', lockId)
  if (!lock) throw new AppError('lock not found', 404)
  if (lock.state !== 'ACTIVE') throw new AppError('lock is not active', 409, 'LOCK_INACTIVE')
  const charge = one<any>('SELECT * FROM charges WHERE id = ?', lock.charge_id)
  const mandate = getMandate(lock.mandate_id)

  if (action === 'cancel') {
    run("UPDATE escrow_locks SET state = 'CANCELLED' WHERE id = ?", lockId)
    run("UPDATE charges SET state = 'CANCELLED', reason = ? WHERE id = ?", reason, charge.id)
    appendAudit('system', 'lock_cancelled', lockId, { charge_id: charge.id, reason })
    return { lock: one<any>('SELECT * FROM escrow_locks WHERE id = ?', lockId), settlement: null, receipt: null }
  }

  const ts = Date.now()
  const settlementId = 'stl_' + randomUUID()
  const railRef = `SANDBOX-${lock.rail.toUpperCase()}-${randomUUID()}`
  run(
    `INSERT INTO settlements(id, lock_id, charge_id, rail_ref, amount_paise, fee_paise, state, idempotency_key, created_at)
     VALUES(?,?,?,?,?,?,'SETTLED',?,?)`,
    settlementId,
    lock.id,
    charge.id,
    railRef,
    lock.amount_paise,
    charge.fee_paise,
    charge.idempotency_key,
    ts,
  )
  const settlement = one<any>('SELECT * FROM settlements WHERE id = ?', settlementId)
  const receiptId = createReceipt(settlement, charge, mandate.payer_id)
  run("UPDATE escrow_locks SET state = 'RELEASED' WHERE id = ?", lockId)
  run("UPDATE charges SET state = 'SETTLED', reason = NULL WHERE id = ?", charge.id)
  appendConsent(mandate.payer_id, 'settlement_released', settlementId, {
    amount_paise: lock.amount_paise,
    fee_paise: charge.fee_paise,
    rail: charge.rail,
  })
  appendAudit('system', 'lock_released', lockId, { charge_id: charge.id, receipt_id: receiptId, reason })
  return {
    lock: one<any>('SELECT * FROM escrow_locks WHERE id = ?', lockId),
    settlement,
    receipt: one<any>('SELECT * FROM receipts WHERE id = ?', receiptId),
  }
}

export function attemptCharge(input: any) {
  const {
    mandate_id,
    amount_paise,
    payee,
    rail = 'upi',
    invoice_hash,
    attestation_ids = [],
    nonce,
    idempotency_key,
    hold = false,
    caller,
    caller_sig,
  } = input ?? {}

  if (!mandate_id || !Number.isInteger(amount_paise) || amount_paise <= 0 || !payee || !nonce || !idempotency_key || !caller || !caller_sig) {
    throw new AppError('mandate_id, amount_paise, payee, nonce, idempotency_key, caller and caller_sig are required')
  }
  const existing = one<any>('SELECT * FROM charges WHERE idempotency_key = ?', idempotency_key)
  if (existing) return { ...chargeDetail(existing.id), replayed: true }

  const mandateRow = one<any>('SELECT * FROM mandates WHERE id = ?', mandate_id)
  if (!mandateRow) throw new AppError('mandate not found', 404)
  const mandate = JSON.parse(mandateRow.canonical_json)
  const railDef = RAILS.find((r) => r.id === rail)
  if (!railDef) throw new AppError('unsupported rail', 400, 'UNSUPPORTED_RAIL')

  const authorityId = mandate.agent_id || mandate.payer
  if (caller !== authorityId) throw new AppError('caller is not authorised under this mandate', 403, 'UNAUTHORIZED_CALLER')
  const authorityKey = principalPublicKey(authorityId)
  const chargeFields = { mandate_id, amount_paise, payee, rail, invoice_hash, nonce, idempotency_key }
  if (!authorityKey || !verifyFields(DOMAIN.charge, chargeFields, caller_sig, authorityKey)) {
    throw new AppError('invalid caller signature', 401, 'BAD_SIGNATURE')
  }

  if (mandateRow.state !== 'ACTIVE') throw new AppError('mandate is not active', 403, 'MANDATE_INACTIVE')
  if (Date.now() > mandate.valid_until) throw new AppError('mandate has expired', 403, 'MANDATE_EXPIRED')
  if (!scopeAllows(mandate.payee_scope, payee)) throw new AppError('payee outside mandate scope', 403, 'SCOPE_VIOLATION')
  if (amount_paise > mandate.per_txn_cap_paise) throw new AppError('amount exceeds per-transaction cap', 403, 'CAP_VIOLATION')
  if (usedPaise(mandate_id) + amount_paise > mandate.total_cap_paise) throw new AppError('amount exceeds total cap', 403, 'CAP_VIOLATION')

  const chainIds = mandate.parent_id ? [mandate.parent_id, mandate_id] : [mandate_id]
  for (const chainId of chainIds) {
    const linked = chainId === mandate_id ? mandate : JSON.parse(one<any>('SELECT canonical_json FROM mandates WHERE id = ?', chainId).canonical_json)
    if (usedPaise(chainId) + amount_paise > linked.total_cap_paise) {
      throw new AppError('amount exceeds a parent mandate cap', 403, 'CAP_VIOLATION')
    }
  }
  if (one('SELECT 1 FROM mandate_usage WHERE mandate_id = ? AND nonce = ?', mandate_id, nonce)) {
    throw new AppError('nonce already used', 409, 'REPLAY')
  }

  const provided = attestation_ids
    .map((id: string) => one<any>('SELECT * FROM attestations WHERE id = ?', id))
    .filter(Boolean) as any[]
  const failures = evaluateConditions(mandate, { amount_paise, payee, invoice_hash }, provided)

  const chargeId = 'chg_' + randomUUID()
  run(
    `INSERT INTO charges(id, mandate_id, amount_paise, fee_paise, payee, rail, invoice_hash, state,
      reason, idempotency_key, caller_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    chargeId,
    mandate_id,
    amount_paise,
    railDef.fee_paise,
    payee,
    rail,
    invoice_hash ?? null,
    failures.length ? 'DECLINED' : 'VALIDATED',
    failures.length ? failures.join('; ') : null,
    idempotency_key,
    caller,
    Date.now(),
  )

  if (failures.length) {
    appendAudit(caller, 'charge_declined', chargeId, { reasons: failures, mandate_id })
    return { ...chargeDetail(chargeId), replayed: false }
  }

  run('INSERT INTO mandate_usage(mandate_id, nonce, amount_paise, charge_id, created_at) VALUES(?,?,?,?,?)', mandate_id, nonce, amount_paise, chargeId, Date.now())
  if (mandate.parent_id) {
    run('INSERT INTO mandate_usage(mandate_id, nonce, amount_paise, charge_id, created_at) VALUES(?,?,?,?,?)', mandate.parent_id, nonce, amount_paise, chargeId, Date.now())
  }

  const lockId = 'lck_' + randomUUID()
  run(
    `INSERT INTO escrow_locks(id, mandate_id, charge_id, amount_paise, rail, partner_ref, state, created_at)
     VALUES(?,?,?,?,?,?,'ACTIVE',?)`,
    lockId,
    mandate_id,
    chargeId,
    amount_paise,
    rail,
    'SANDBOX-' + randomUUID(),
    Date.now(),
  )
  run("UPDATE charges SET state = 'LOCKED' WHERE id = ?", chargeId)
  appendConsent(mandate.payer, 'charge_authorized', chargeId, { amount_paise, fee_paise: railDef.fee_paise, rail })
  appendAudit(caller, 'charge_locked', chargeId, { lock_id: lockId, mandate_id })

  if (!hold) finalizeLock(lockId, 'release', 'automatic settlement via ' + rail)
  return { ...chargeDetail(chargeId), replayed: false }
}

export function revokeMandate(mandateId: string, input: any) {
  const { signature, nonce, created_at, revoked_by } = input ?? {}
  if (!signature || !nonce || !Number.isInteger(created_at) || !revoked_by) {
    throw new AppError('signature, nonce, created_at and revoked_by are required')
  }
  const row = getMandate(mandateId)
  if (revoked_by !== row.payer_id) throw new AppError('only the payer may revoke', 403)
  const payerKey = principalPublicKey(row.payer_id)
  const fields = { mandate_id: mandateId, nonce, created_at, revoked_by }
  if (!payerKey || !verifyFields(DOMAIN.revocation, fields, signature, payerKey)) {
    throw new AppError('invalid revocation signature', 401, 'BAD_SIGNATURE')
  }
  const id = hashId(DOMAIN.revocation, fields)
  run('INSERT INTO revocations(id, mandate_id, signature, nonce, created_at) VALUES(?,?,?,?,?)', id, mandateId, signature, nonce, created_at)
  const children = many<{ id: string }>('SELECT id FROM mandates WHERE parent_id = ?', mandateId).map((c) => c.id)
  const affected = [mandateId, ...children]
  for (const target of affected) {
    run("UPDATE mandates SET state = 'REVOKED' WHERE id = ?", target)
    for (const lock of many<{ id: string }>("SELECT id FROM escrow_locks WHERE mandate_id = ? AND state = 'ACTIVE'", target)) {
      finalizeLock(lock.id, 'cancel', 'mandate revoked by payer')
    }
  }
  appendConsent(row.payer_id, 'mandate_revoked', mandateId, { affected })
  appendAudit(row.payer_id, 'mandate_revoked', mandateId, { affected })
  return { id, mandate_id: mandateId, affected }
}

export function getReceipt(id: string) {
  const row = one<any>('SELECT * FROM receipts WHERE id = ?', id)
  if (!row) throw new AppError('receipt not found', 404)
  return { ...row, fields: JSON.parse(row.canonical_json) }
}

export function verifyReceipt(id: string) {
  const row = one<any>('SELECT * FROM receipts WHERE id = ?', id)
  if (!row) throw new AppError('receipt not found', 404)
  const fields = JSON.parse(row.canonical_json)
  const expectedId = hashId(DOMAIN.receipt, fields)
  const ok = expectedId === id && verifyFields(DOMAIN.receipt, fields, row.signature, serverPublicKey())
  return { ok, id, expected_id: expectedId, receipt: row }
}

export function overview() {
  const count = (sql: string, ...params: any[]) => one<{ n: number }>(sql, ...params)?.n ?? 0
  return {
    principals: count('SELECT COUNT(*) AS n FROM principals'),
    mandates: count('SELECT COUNT(*) AS n FROM mandates'),
    active_mandates: count("SELECT COUNT(*) AS n FROM mandates WHERE state = 'ACTIVE'"),
    charges: count('SELECT COUNT(*) AS n FROM charges'),
    settled_charges: count("SELECT COUNT(*) AS n FROM charges WHERE state = 'SETTLED'"),
    active_locks: count("SELECT COUNT(*) AS n FROM escrow_locks WHERE state = 'ACTIVE'"),
    receipts: count('SELECT COUNT(*) AS n FROM receipts'),
    settled_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM settlements WHERE state = 'SETTLED'"),
    platform_fee_paise: count(`SELECT COALESCE(SUM(s.fee_paise),0) AS n
      FROM settlements s JOIN charges c ON c.id = s.charge_id WHERE c.rail = 'upi'`),
    sandbox_notice: 'No real money moves. All rail references are prefixed SANDBOX-.',
  }
}

export function listCharges() {
  return many<any>('SELECT * FROM charges ORDER BY created_at DESC LIMIT 200')
}
export function listLocks() {
  return many<any>('SELECT * FROM escrow_locks ORDER BY created_at DESC LIMIT 200')
}
export function listAttestations() {
  return many<any>('SELECT * FROM attestations ORDER BY created_at DESC LIMIT 200')
}
export function listReceipts() {
  return many<any>('SELECT id, settlement_id, payer_id, payee, amount_paise, fee_paise, rail, created_at FROM receipts ORDER BY created_at DESC LIMIT 200')
}
export function consentEvents(limit = 200) {
  return many<any>('SELECT * FROM consent_events ORDER BY seq DESC LIMIT ?', Math.min(Math.max(limit, 1), 1000))
}
export function auditEvents(limit = 200) {
  return many<any>('SELECT * FROM audit_events ORDER BY seq DESC LIMIT ?', Math.min(Math.max(limit, 1), 1000))
}

export function exportCsv(type: string): { filename: string; content: string } {
  const allowed: Record<string, string> = {
    mandates: 'SELECT id, payer_id, agent_id, parent_id, state, created_at FROM mandates ORDER BY created_at',
    charges: 'SELECT id, mandate_id, amount_paise, fee_paise, payee, rail, state, reason, created_at FROM charges ORDER BY created_at',
    receipts: 'SELECT id, settlement_id, payer_id, payee, amount_paise, fee_paise, rail, created_at FROM receipts ORDER BY created_at',
    audit: 'SELECT seq, ts, actor, action, target, hash FROM audit_events ORDER BY seq',
  }
  const sql = allowed[type]
  if (!sql) throw new AppError('unsupported export type', 404)
  const rows = many<any>(sql)
  if (!rows.length) return { filename: `${type}.csv`, content: '' }
  const headers = Object.keys(rows[0])
  const escape = (value: any) => `"${String(value ?? '').replace(/"/g, '""')}"`
  const content = [headers.join(','), ...rows.map((r) => headers.map((h) => escape(r[h])).join(','))].join('\n') + '\n'
  return { filename: `${type}.csv`, content }
}
