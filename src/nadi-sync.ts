import { randomUUID } from 'node:crypto'
import { many, one, run, transaction } from './db.ts'
import {
  isNadiIntegrationEnabled,
  nadiAccountsForPhone,
  nadiLinkRequestsForUser,
  normalisePhone,
  samePhone,
  type NadiAccount,
  type NadiLinkRequest,
  type NadiProvider,
  type NadiRequestStatus,
} from './nadi.ts'

/**
 * Mirrors Nadi Admin's account and request state into Amanat. Nadi remains the
 * source of truth: this file may only copy records and create the local
 * connection after the SNSX Bank / Nadi app has accepted.
 */

const PROVIDER_LABEL: Record<NadiProvider, string> = {
  SNSX_BANK: 'SNSX Bank',
  NADI_PAY: 'Nadi Pay',
}

function canonicalPhone(value: unknown): string {
  const phone = normalisePhone(value)
  return phone.length === 10 ? `+91${phone}` : String(value ?? '')
}

function mask(value: unknown): string {
  const text = String(value ?? '')
  if (!text) return '—'
  if (text.length <= 4) return '****'
  return `${text.slice(0, 2)}********${text.slice(-4)}`
}

function localStatus(status: NadiRequestStatus): string {
  switch (status) {
    case 'accepted':
      return 'ACCEPTED'
    case 'rejected':
      return 'REJECTED'
    case 'cancelled':
    case 'revoked':
      return 'CANCELLED'
    default:
      return 'PENDING'
  }
}

function remoteKey(request: NadiLinkRequest): string {
  return request.provider === 'SNSX_BANK' ? String(request.accountId || '') : String(request.nadiUserId)
}

function upsertIdentity(user: any, account: NadiAccount) {
  const existing = one<any>(
    'SELECT * FROM external_identities WHERE provider = ? AND remote_account_id = ?',
    account.provider,
    account.remoteAccountId,
  )
  const phone = canonicalPhone(user.phone)
  const metadata = JSON.stringify(account.metadata || {})
  if (existing) {
    run(
      `UPDATE external_identities
       SET phone = ?, account_ref = ?, holder_name = ?, state = 'ACTIVE', source = 'NADI_ADMIN',
           verified = 1, partner_registered_at = ?, remote_user_id = ?, remote_metadata_json = ?
       WHERE id = ?`,
      phone,
      account.accountRef,
      account.holderName,
      account.registeredAt || Date.now(),
      account.remoteUserId,
      metadata,
      existing.id,
    )
    return one<any>('SELECT * FROM external_identities WHERE id = ?', existing.id)!
  }
  const id = 'ext_' + randomUUID()
  run(
    `INSERT INTO external_identities
      (id, provider, phone, account_ref, holder_name, state, source, created_by, verified,
       partner_registered_at, remote_account_id, remote_user_id, remote_metadata_json)
     VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'NADI_ADMIN', NULL, 1, ?, ?, ?, ?)`,
    id,
    account.provider,
    phone,
    account.accountRef,
    account.holderName,
    account.registeredAt || Date.now(),
    account.remoteAccountId,
    account.remoteUserId,
    metadata,
  )
  return one<any>('SELECT * FROM external_identities WHERE id = ?', id)!
}

function ensureRequestIdentity(user: any, request: NadiLinkRequest) {
  const key = remoteKey(request)
  const identity = one<any>(
    'SELECT * FROM external_identities WHERE provider = ? AND remote_account_id = ?',
    request.provider,
    key,
  )
  if (identity) return identity
  const id = 'ext_' + randomUUID()
  run(
    `INSERT INTO external_identities
      (id, provider, phone, account_ref, holder_name, state, source, created_by, verified,
       partner_registered_at, remote_account_id, remote_user_id, remote_metadata_json)
     VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'NADI_ADMIN', NULL, 1, ?, ?, ?, '{}')`,
    id,
    request.provider,
    canonicalPhone(user.phone),
    request.accountRef,
    request.holderName,
    request.createdAt,
    key,
    request.nadiUserId,
  )
  return one<any>('SELECT * FROM external_identities WHERE id = ?', id)!
}

function mirrorRequest(user: any, request: NadiLinkRequest) {
  const identity = ensureRequestIdentity(user, request)
  const status = localStatus(request.status)
  const decidedAt = request.decidedAt || (status === 'PENDING' ? null : request.createdAt)
  const reason = request.reason || (status === 'CANCELLED' ? 'revoked by the SNSX Bank / Nadi app' : null)
  // Scope by Amanat user: a remote id is unique inside Nadi Admin, but a test
  // fixture or a rebuilt registry could reuse one. Never move a request across
  // accounts just because two systems generated the same string.
  let local = one<any>(
    'SELECT * FROM gateway_connection_requests WHERE user_id = ? AND remote_request_id = ?',
    user.id,
    request.id,
  )
  if (!local) {
    local = one<any>(
      'SELECT * FROM gateway_connection_requests WHERE user_id = ? AND request_ref = ?',
      user.id,
      request.requestRef,
    )
  }
  if (!local) {
    const id = 'creq_' + crypto.randomUUID()
    run(
      `INSERT INTO gateway_connection_requests
        (id, request_ref, user_id, provider, external_id, phone, status, note, requested_at,
         decided_at, decided_by, decision_reason, remote_request_id, channel)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NADI_APP')`,
      id,
      request.requestRef,
      user.id,
      request.provider,
      identity.id,
      canonicalPhone(user.phone),
      status,
      request.note || null,
      request.createdAt,
      decidedAt,
      request.decidedBy || (status === 'PENDING' ? null : 'NADI_APP'),
      reason,
      request.id,
    )
    local = one<any>('SELECT * FROM gateway_connection_requests WHERE id = ?', id)
  } else {
    run(
      `UPDATE gateway_connection_requests
       SET provider = ?, external_id = ?, status = ?, decided_at = ?, decided_by = ?,
           decision_reason = ?, remote_request_id = ?, channel = 'NADI_APP'
       WHERE id = ?`,
      request.provider,
      identity.id,
      status,
      decidedAt,
      request.decidedBy || (status === 'PENDING' ? null : 'NADI_APP'),
      reason,
      request.id,
      local.id,
    )
  }

  const connection = one<any>(
    'SELECT * FROM user_connections WHERE user_id = ? AND request_id = ? ORDER BY connected_at DESC LIMIT 1',
    user.id,
    local.id,
  )
  if (status === 'ACCEPTED') {
    const accountActive = identity.state === 'ACTIVE'
    const providerConnection = one<any>(
      "SELECT * FROM user_connections WHERE user_id = ? AND provider = ? AND state = 'ACTIVE' LIMIT 1",
      user.id,
      request.provider,
    )
    if (accountActive && !providerConnection) {
      const acceptedAt = request.decidedAt || request.createdAt || Date.now()
      run(
        `INSERT INTO user_connections
          (id, user_id, provider, external_id, state, connected_at, request_id, accepted_at)
         VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
        'conn_' + randomUUID(),
        user.id,
        request.provider,
        identity.id,
        acceptedAt,
        local.id,
        acceptedAt,
      )
    }
  } else if (connection && connection.state === 'ACTIVE') {
    run("UPDATE user_connections SET state = 'DISCONNECTED' WHERE id = ?", connection.id)
  }
}

export type NadiSyncResult = {
  ok: boolean
  skipped?: boolean
  error?: string
  accounts?: number
  requests?: number
}

async function syncNadiForUserId(userId: string): Promise<NadiSyncResult> {
  if (!isNadiIntegrationEnabled()) return { ok: false, skipped: true, error: 'not configured' }
  const user = one<any>("SELECT * FROM gateway_users WHERE id = ? AND state = 'ACTIVE'", userId)
  if (!user) return { ok: false, error: 'active Amanat user not found' }

  let accounts: NadiAccount[]
  let requests: NadiLinkRequest[]
  try {
    ;[accounts, requests] = await Promise.all([
      nadiAccountsForPhone(user.phone),
      nadiLinkRequestsForUser(user.id),
    ])
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Nadi Admin sync failed',
    }
  }

  // The integration response is phone-scoped by Nadi Admin. Verify the
  // registered number again before mirroring anything; never invent an owner.
  const safeAccounts = accounts.filter(
    (account) =>
      account.remoteUserId &&
      account.remoteAccountId &&
      samePhone(account.phone, user.phone),
  )
  const remoteIds = new Set(safeAccounts.map((account) => account.remoteAccountId))

  transaction(() => {
    for (const account of safeAccounts) upsertIdentity(user, account)

    const existing = many<any>(
      "SELECT * FROM external_identities WHERE source = 'NADI_ADMIN' AND state = 'ACTIVE'",
    )
    for (const row of existing) {
      if (!samePhone(row.phone, user.phone)) continue
      if (!remoteIds.has(String(row.remote_account_id))) {
        run("UPDATE external_identities SET state = 'ARCHIVED' WHERE id = ?", row.id)
      }
    }

    for (const request of requests) {
      if (!request || request.amanatUserId !== user.id) continue
      if (!['SNSX_BANK', 'NADI_PAY'].includes(request.provider)) continue
      mirrorRequest(user, request)
    }
  })

  return { ok: true, accounts: safeAccounts.length, requests: requests.length }
}

export async function syncNadiForToken(token: string): Promise<NadiSyncResult> {
  const row = one<{ id: string }>(
    "SELECT id FROM gateway_users WHERE token = ? AND state = 'ACTIVE'",
    token,
  )
  if (!row) return { ok: false, error: 'invalid gateway token' }
  return syncNadiForUserId(row.id)
}

export async function syncNadiForUser(userId: string): Promise<NadiSyncResult> {
  return syncNadiForUserId(userId)
}

export function nadiProviderLabel(provider: string): string {
  return PROVIDER_LABEL[provider as NadiProvider] || provider
}
