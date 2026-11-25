import { randomUUID } from 'node:crypto'
import { canonical, DOMAIN, hashId, sha256, verifyFields } from './crypto.ts'
import { AppError, appendAudit, appendConsent, principalPublicKey } from './core.ts'
import { many, one, run } from './db.ts'

export function createPrivacyNotice(input: any) {
  const { text, purposes = [], retention_days, actor = 'operator' } = input ?? {}
  if (!text || !Number.isInteger(retention_days) || retention_days <= 0 || !Array.isArray(purposes)) {
    throw new AppError('text, purposes array and positive retention_days are required')
  }
  const previous = one<{ version: number }>('SELECT version FROM privacy_notices ORDER BY version DESC LIMIT 1')
  const version = (previous?.version ?? 0) + 1
  const id = 'notice_' + sha256(canonical({ version, text, purposes, retention_days })).slice(0, 16)
  run(
    'INSERT INTO privacy_notices(id, version, text, purposes_json, retention_days, created_at) VALUES(?,?,?,?,?,?)',
    id,
    version,
    text,
    canonical(purposes),
    retention_days,
    Date.now(),
  )
  appendAudit(actor, 'privacy_notice_published', id, { version, retention_days })
  return getPrivacyNotice(id)
}

export function getPrivacyNotice(id: string) {
  const row = one<any>('SELECT * FROM privacy_notices WHERE id = ?', id)
  if (!row) throw new AppError('privacy notice not found', 404, 'NOT_FOUND')
  return { ...row, purposes: JSON.parse(row.purposes_json) }
}

export function listPrivacyNotices() {
  return many<any>('SELECT * FROM privacy_notices ORDER BY version DESC')
}

export function getPrivacyConsent(id: string) {
  const row = one<any>('SELECT * FROM privacy_consents WHERE id = ?', id)
  if (!row) throw new AppError('privacy consent not found', 404, 'NOT_FOUND')
  return { ...row, purposes: JSON.parse(row.purposes_json) }
}

/** Payer-signed consent against a specific published notice. */
export function recordPrivacyConsent(input: any) {
  const { principal_id, notice_id, purposes, nonce, created_at, signature } = input ?? {}
  if (!principal_id || !notice_id || !Array.isArray(purposes) || !nonce || !Number.isInteger(created_at) || !signature) {
    throw new AppError('principal_id, notice_id, purposes, nonce, created_at and signature are required')
  }
  const notice = getPrivacyNotice(notice_id)
  const unknown = purposes.filter((p: string) => !notice.purposes.includes(p))
  if (unknown.length) throw new AppError(`purposes not in notice: ${unknown.join(', ')}`)
  const fields = { principal_id, notice_id, purposes, nonce, created_at }
  const key = principalPublicKey(principal_id)
  if (!key || !verifyFields(DOMAIN.privacy, fields, signature, key)) {
    throw new AppError('invalid privacy consent signature', 401, 'BAD_SIGNATURE')
  }
  const id = 'pcons_' + hashId(DOMAIN.privacy, fields).slice(0, 24)
  run(
    `INSERT INTO privacy_consents(id, principal_id, notice_id, purposes_json, state, consented_at)
     VALUES(?,?,?,?,'ACTIVE',?)`,
    id,
    principal_id,
    notice_id,
    canonical(purposes),
    created_at,
  )
  appendConsent(principal_id, 'privacy_consent_recorded', id, { notice_id, purposes })
  appendAudit(principal_id, 'privacy_consent_recorded', id, { notice_version: notice.version })
  return getPrivacyConsent(id)
}

/** Withdrawal is as easy as consent: one signed action stops future mandates. */
export function withdrawPrivacyConsent(input: any) {
  const { consent_id, principal_id, nonce, created_at, signature } = input ?? {}
  if (!consent_id || !principal_id || !nonce || !Number.isInteger(created_at) || !signature) {
    throw new AppError('consent_id, principal_id, nonce, created_at and signature are required')
  }
  const consent = getPrivacyConsent(consent_id)
  if (consent.principal_id !== principal_id) throw new AppError('consent belongs to another principal', 403)
  if (consent.state === 'WITHDRAWN') return { ...consent, already_withdrawn: true }
  const fields = { consent_id, principal_id, nonce, created_at }
  const key = principalPublicKey(principal_id)
  if (!key || !verifyFields(DOMAIN.privacy, fields, signature, key)) {
    throw new AppError('invalid withdrawal signature', 401, 'BAD_SIGNATURE')
  }
  run("UPDATE privacy_consents SET state = 'WITHDRAWN', withdrawn_at = ? WHERE id = ?", Date.now(), consent_id)
  const suspended = run(
    "UPDATE mandates SET state = 'SUSPENDED' WHERE payer_id = ? AND state = 'ACTIVE'",
    principal_id,
  )
  run(
    `UPDATE upi_emandates SET state = 'PAUSED', updated_at = ?
     WHERE mandate_id IN (SELECT id FROM mandates WHERE payer_id = ?)`,
    Date.now(),
    principal_id,
  )
  appendConsent(principal_id, 'privacy_consent_withdrawn', consent_id, { mandates_suspended: suspended.changes })
  appendAudit(principal_id, 'privacy_consent_withdrawn', consent_id, { mandates_suspended: suspended.changes })
  return { ...getPrivacyConsent(consent_id), mandates_suspended: suspended.changes, already_withdrawn: false }
}

export function openRightsRequest(input: any) {
  const { principal_id, request_type, details = {}, nonce, created_at, signature } = input ?? {}
  const allowed = ['ACCESS', 'CORRECTION', 'ERASURE', 'NOMINATION', 'GRIEVANCE']
  if (!principal_id || !allowed.includes(request_type) || !nonce || !Number.isInteger(created_at) || !signature) {
    throw new AppError(`principal_id, request_type (${allowed.join('|')}), nonce, created_at and signature are required`)
  }
  const fields = { principal_id, request_type, details, nonce, created_at }
  const key = principalPublicKey(principal_id)
  if (!key || !verifyFields(DOMAIN.privacy, fields, signature, key)) {
    throw new AppError('invalid rights request signature', 401, 'BAD_SIGNATURE')
  }
  const id = 'right_' + randomUUID()
  run(
    `INSERT INTO rights_requests(id, principal_id, request_type, details_json, state, created_at)
     VALUES(?,?,?,?,'OPEN',?)`,
    id,
    principal_id,
    request_type,
    canonical(details),
    created_at,
  )
  appendAudit(principal_id, 'privacy_rights_requested', id, { request_type })
  return getRightsRequest(id)
}

export function getRightsRequest(id: string) {
  const row = one<any>('SELECT * FROM rights_requests WHERE id = ?', id)
  if (!row) throw new AppError('rights request not found', 404, 'NOT_FOUND')
  return { ...row, details: JSON.parse(row.details_json) }
}

export function listRightsRequests() {
  return many<any>('SELECT * FROM rights_requests ORDER BY created_at DESC LIMIT 200')
}

/** Dual-control closure: operator records two distinct approvals, never deletes data silently. */
export function closeRightsRequest(id: string, input: any) {
  const request = getRightsRequest(id)
  if (request.state === 'CLOSED') return { ...request, already_closed: true }
  const approvals = Array.isArray(input?.approvals) ? input.approvals : []
  if (approvals.length < 2 || new Set(approvals).size < 2) {
    throw new AppError('dual control requires two distinct approvals')
  }
  run("UPDATE rights_requests SET state = 'CLOSED', closed_at = ? WHERE id = ?", Date.now(), id)
  appendAudit('operator', 'privacy_rights_closed', id, { approvals, request_type: request.request_type })
  return { ...getRightsRequest(id), already_closed: false }
}

export function privacyOverview() {
  const count = (sql: string, ...params: any[]) => one<{ n: number }>(sql, ...params)?.n ?? 0
  return {
    notices: count('SELECT COUNT(*) AS n FROM privacy_notices'),
    active_consents: count("SELECT COUNT(*) AS n FROM privacy_consents WHERE state = 'ACTIVE'"),
    withdrawn_consents: count("SELECT COUNT(*) AS n FROM privacy_consents WHERE state = 'WITHDRAWN'"),
    open_rights_requests: count("SELECT COUNT(*) AS n FROM rights_requests WHERE state = 'OPEN'"),
    closed_rights_requests: count("SELECT COUNT(*) AS n FROM rights_requests WHERE state = 'CLOSED'"),
    note: 'Internal signed consent evidence is not a claim of Consent Manager registration.',
  }
}
