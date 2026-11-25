import { randomUUID } from 'node:crypto'
import { canonical, DOMAIN, hashId, sha256, signFields, verifyFields } from './crypto.ts'
import {
  AppError,
  appendAudit,
  appendConsent,
  finalizeLock,
  getMandate,
  getReceipt,
  principalPublicKey,
  signAsServer,
  verifyAsServer,
} from './core.ts'
import { many, one, run } from './db.ts'

/* -------------------------------------------------------------------------- */
/* Disputes and arbitration                                                    */
/* -------------------------------------------------------------------------- */

function evidenceForSettlement(settlementId: string) {
  const settlement = one<any>('SELECT * FROM settlements WHERE id = ?', settlementId)
  if (!settlement) throw new AppError('settlement not found', 404, 'NOT_FOUND')
  const charge = one<any>('SELECT * FROM charges WHERE id = ?', settlement.charge_id)
  const lock = one<any>('SELECT * FROM escrow_locks WHERE id = ?', settlement.lock_id)
  const mandate = getMandate(lock.mandate_id)
  const receipt = one<any>('SELECT * FROM receipts WHERE settlement_id = ?', settlementId)
  const attestations = charge.invoice_hash
    ? many<any>('SELECT id, attestor_id, claim_type, subject_ref, payload_json, signature FROM attestations WHERE subject_ref = ?', charge.invoice_hash)
    : []
  return { settlement, charge, lock, mandate, receipt, attestations }
}

export function getDispute(id: string) {
  const row = one<any>('SELECT * FROM disputes WHERE id = ?', id)
  if (!row) throw new AppError('dispute not found', 404, 'NOT_FOUND')
  return row
}

export function listDisputes() {
  return many<any>('SELECT * FROM disputes ORDER BY created_at DESC LIMIT 200')
}

/** Either payer or payee may open a dispute against a signed settlement. */
export function openDispute(input: any) {
  const { settlement_id, opened_by, reason, nonce, created_at, signature } = input ?? {}
  if (!settlement_id || !opened_by || !reason || !nonce || !Number.isInteger(created_at) || !signature) {
    throw new AppError('settlement_id, opened_by, reason, nonce, created_at and signature are required')
  }
  const fields = { settlement_id, opened_by, reason, nonce, created_at }
  const openerKey = principalPublicKey(opened_by)
  if (!openerKey || !verifyFields(DOMAIN.dispute, fields, signature, openerKey)) {
    throw new AppError('invalid dispute signature', 401, 'BAD_SIGNATURE')
  }
  const evidence = evidenceForSettlement(settlement_id)
  if (!['SETTLED', 'REFUNDED'].includes(evidence.settlement.state)) {
    throw new AppError('settlement is not in a disputable state', 409, 'SETTLEMENT_STATE')
  }
  const id = 'dsp_' + randomUUID()
  const evidenceHash = sha256(canonical(evidence))
  run(
    `INSERT INTO disputes(id, settlement_id, opened_by, reason, evidence_hash, state, decision, created_at)
     VALUES(?,?,?,?,?,'OPEN',NULL,?)`,
    id,
    settlement_id,
    opened_by,
    reason,
    evidenceHash,
    created_at,
  )
  appendAudit(opened_by, 'dispute_opened', id, { settlement_id, evidence_hash: evidenceHash })
  return getDispute(id)
}

/** Arbiter decision. REFUND/RELEASE move the sandbox lock; REJECT only closes. */
export function decideDispute(input: any) {
  const { dispute_id, decision, decided_by, reason, nonce, created_at, signature } = input ?? {}
  if (!dispute_id || !decision || !decided_by || !nonce || !Number.isInteger(created_at) || !signature) {
    throw new AppError('dispute_id, decision, decided_by, nonce, created_at and signature are required')
  }
  if (!['REFUND', 'RELEASE', 'REJECT'].includes(decision)) throw new AppError('invalid dispute decision')
  const fields = { dispute_id, decision, decided_by, reason: reason ?? null, nonce, created_at }
  const arbiter = one<any>("SELECT * FROM principals WHERE id = ? AND type = 'attestor'", decided_by)
  const trust = one<any>("SELECT trust_domain FROM attestors WHERE id = ?", decided_by)?.trust_domain
  if (!arbiter || trust !== 'arbiter') throw new AppError('decider is not a registered arbiter', 403, 'NOT_ARBITER')
  if (!verifyFields(DOMAIN.dispute, fields, signature, arbiter.public_key)) {
    throw new AppError('invalid arbitration signature', 401, 'BAD_SIGNATURE')
  }

  const dispute = getDispute(dispute_id)
  if (dispute.state !== 'OPEN') throw new AppError('dispute is already decided', 409, 'DISPUTE_CLOSED')
  const evidence = evidenceForSettlement(dispute.settlement_id)
  let fundsAction = 'NONE'

  if (decision === 'REFUND' && evidence.settlement.state === 'SETTLED') {
    run("UPDATE settlements SET state = 'REFUNDED' WHERE id = ?", evidence.settlement.id)
    run("UPDATE charges SET state = 'REFUNDED', reason = ? WHERE id = ?", `dispute refund: ${reason ?? 'no reason given'}`, evidence.charge.id)
    appendConsent(evidence.mandate.payer_id, 'dispute_refund', evidence.settlement.id, {
      dispute_id,
      amount_paise: evidence.settlement.amount_paise,
    })
    fundsAction = 'REFUNDED'
  } else if (decision === 'RELEASE' && evidence.lock.state === 'ACTIVE') {
    finalizeLock(evidence.lock.id, 'release', `arbitration release: ${reason ?? 'no reason given'}`)
    fundsAction = 'RELEASED'
  }

  run(
    "UPDATE disputes SET state = 'DECIDED', decision = ?, decided_by = ?, decided_at = ? WHERE id = ?",
    decision,
    decided_by,
    Date.now(),
    dispute_id,
  )
  appendAudit(decided_by, 'dispute_decided', dispute_id, { decision, funds_action: fundsAction, reason: reason ?? null })
  return { ...getDispute(dispute_id), funds_action: fundsAction }
}

/* -------------------------------------------------------------------------- */
/* Escrow / settlement reconciliation                                          */
/* -------------------------------------------------------------------------- */

export function getReconciliation(id: string) {
  const row = one<any>('SELECT * FROM reconciliation_reports WHERE id = ?', id)
  if (!row) throw new AppError('reconciliation report not found', 404, 'NOT_FOUND')
  return { ...row, breaks: JSON.parse(row.breaks_json) }
}

export function listReconciliations() {
  return many<any>(
    'SELECT id, period, expected_count, actual_count, report_hash, created_at FROM reconciliation_reports ORDER BY created_at DESC LIMIT 200',
  )
}

/** Compares Amanat's signed settlement ledger with a partner statement. */
export function runReconciliation(input: any) {
  const { period, partner_lines = [] } = input ?? {}
  if (!period || !Array.isArray(partner_lines)) throw new AppError('period and partner_lines array are required')
  const existing = one<any>('SELECT id FROM reconciliation_reports WHERE period = ?', period)
  if (existing) return { ...getReconciliation(existing.id), replayed: true }

  const expected = many<any>("SELECT id, rail_ref, amount_paise, created_at FROM settlements WHERE state IN ('SETTLED','REFUNDED') ORDER BY created_at")
  const expectedByRef = new Map(expected.map((row) => [row.rail_ref, row]))
  const partnerCounts = new Map<string, number>()
  const breaks: any[] = []

  for (const line of partner_lines) {
    const ref = line?.partner_ref
    const amount = line?.amount_paise
    if (!ref || !Number.isInteger(amount)) {
      breaks.push({ type: 'INVALID_PARTNER_LINE', line })
      continue
    }
    partnerCounts.set(ref, (partnerCounts.get(ref) ?? 0) + 1)
    const match = expectedByRef.get(ref)
    if (!match) breaks.push({ type: 'ORPHAN_IN_PARTNER', partner_ref: ref, amount_paise: amount })
    else if (match.amount_paise !== amount) {
      breaks.push({
        type: 'AMOUNT_MISMATCH',
        partner_ref: ref,
        amanat_paise: match.amount_paise,
        partner_paise: amount,
      })
    }
  }
  for (const [ref, count] of partnerCounts) {
    if (count > 1) breaks.push({ type: 'DUPLICATE_PARTNER_REF', partner_ref: ref, count })
  }
  for (const row of expected) {
    if (!partnerCounts.has(row.rail_ref)) {
      breaks.push({ type: 'MISSING_IN_PARTNER', partner_ref: row.rail_ref, amount_paise: row.amount_paise })
    }
  }

  const fields = {
    v: 1,
    kind: 'amanat-reconciliation',
    period,
    expected_count: expected.length,
    actual_count: partner_lines.length,
    breaks,
    generated_at: Date.now(),
  }
  const id = hashId(DOMAIN.reconciliation, fields)
  const signature = signAsServer(DOMAIN.reconciliation, fields)
  run(
    `INSERT INTO reconciliation_reports(id, period, expected_count, actual_count, breaks_json, report_hash, signature, created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
    id,
    period,
    fields.expected_count,
    fields.actual_count,
    canonical(breaks),
    id,
    signature,
    fields.generated_at,
  )
  appendAudit('reconciliation', 'report_signed', id, {
    period,
    expected_count: fields.expected_count,
    break_count: breaks.length,
  })
  return { ...getReconciliation(id), replayed: false }
}

export function verifyReconciliation(id: string) {
  const row = one<any>('SELECT * FROM reconciliation_reports WHERE id = ?', id)
  if (!row) throw new AppError('reconciliation report not found', 404, 'NOT_FOUND')
  const fields = {
    v: 1,
    kind: 'amanat-reconciliation',
    period: row.period,
    expected_count: row.expected_count,
    actual_count: row.actual_count,
    breaks: JSON.parse(row.breaks_json),
    generated_at: row.created_at,
  }
  const hashOk = hashId(DOMAIN.reconciliation, fields) === id
  const signatureOk = verifyAsServer(DOMAIN.reconciliation, fields, row.signature)
  return { ok: hashOk && signatureOk, id, hash_ok: hashOk, signature_ok: signatureOk }
}
