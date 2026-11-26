import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { canonical, DOMAIN, sha256 } from './crypto.ts'
import { AppError, appendAudit, killSwitchOn, signAsServer, verifyAsServer } from './core.ts'
import { many, one, run, transaction } from './db.ts'
import { CHECKOUT_MODES, linkQrPayload } from './checkout.ts'
import {
  cancelNadiLinkRequest,
  createNadiLinkRequest,
  isNadiIntegrationEnabled,
  normalisePhone as nadiPhone,
  revokeNadiLinkRequest,
} from './nadi.ts'

/**
 * SNSX Fin System · Amanat Pay Gateway — closed-loop sandbox.
 *
 * Identity connection is strict:
 *   1. Nadi Admin holds the real SNSX Bank / Nadi Pay account record.
 *   2. The Amanat user's registered phone must match its final ten digits.
 *   3. The user can only request a visible matching account.
 *   4. The request is accepted or rejected inside the SNSX Bank or Nadi app.
 *   5. Only an accepted request becomes a usable settlement/payment connection.
 *
 * When NADI_INTEGRATION_URL and NADI_INTEGRATION_KEY are set, Nadi Admin is the
 * source of truth. The local partner-web bridge remains only as an explicit
 * test/fallback mode when integration is disabled. No real money is moved.
 */

const PROVIDERS = ['SNSX_BANK', 'NADI_PAY'] as const
type Provider = (typeof PROVIDERS)[number]

const APP_FOR_PROVIDER: Record<Provider, string> = {
  SNSX_BANK: 'SNSX_BANK_APP',
  NADI_PAY: 'NADI_PAY_APP',
}

const PROVIDER_LABEL: Record<Provider, string> = {
  SNSX_BANK: 'SNSX Bank',
  NADI_PAY: 'Nadi Pay',
}

const DEMO_CREDITS_PAISE = 500_000
const MAX_TOPUP_PAISE = 1_000_000
const MAX_PHOTO_BYTES = 2 * 1024 * 1024
const ALLOWED_PHOTO_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const WEBHOOK_EVENTS = [
  'payment.settled',
  'payment.refunded',
  'link.created',
  'link.closed',
  'payout.processed',
  'identity.connected',
]

function isProvider(value: any): value is Provider {
  return PROVIDERS.includes(value)
}

function mask(value: string | null | undefined) {
  if (!value) return '—'
  if (String(value).startsWith('SANDBOX-')) return value
  if (value.length <= 4) return '****'
  return `${value.slice(0, 2)}********${value.slice(-4)}`
}

function normalisePhone(value: any) {
  const phone = String(value ?? '').replace(/[\s-]/g, '')
  if (!/^\+?[0-9]{8,15}$/.test(phone)) {
    throw new AppError('phone must be 8–15 digits, optionally prefixed with +')
  }
  return phone
}

/** True when both numbers share the same final ten digits. */
function sameRegisteredPhone(left: any, right: any) {
  const phone = nadiPhone(left)
  return phone.length === 10 && phone === nadiPhone(right)
}

function nadiFailure(error: unknown): AppError {
  if (error instanceof AppError) return error
  return new AppError(
    error instanceof Error ? error.message : 'Nadi Admin integration failed',
    502,
    'NADI_INTEGRATION_UNAVAILABLE',
  )
}

function hashPartnerPin(pin: any) {
  const value = String(pin ?? '')
  if (!/^[0-9]{4,8}$/.test(value)) throw new AppError('partner PIN must be 4–8 digits')
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(value, salt, 32).toString('hex')
  return { salt, hash }
}

function checkPartnerPin(pin: any, salt: string | null, expected: string | null) {
  if (!salt || !expected) return false
  try {
    const actual = scryptSync(String(pin ?? ''), salt, 32)
    const stored = Buffer.from(expected, 'hex')
    return actual.length === stored.length && timingSafeEqual(actual, stored)
  } catch {
    return false
  }
}

/* -------------------------------------------------------------------------- */
/* Internal helpers                                                            */
/* -------------------------------------------------------------------------- */

function queueEvent(eventType: string, targetApp: string, payload: any, externalId: string | null = null) {
  const id = 'evt_' + randomUUID()
  run(
    `INSERT INTO gateway_events(id, event_type, target_app, external_id, payload_json, state, created_at)
     VALUES(?,?,?,?,?,'QUEUED',?)`,
    id,
    eventType,
    targetApp,
    externalId,
    canonical(payload),
    Date.now(),
  )
  return id
}

function moveWallet(userId: string, delta: number, reason: string, refType: string, refId: string) {
  const existing = one<any>('SELECT 1 FROM gateway_wallets WHERE user_id = ?', userId)
  if (!existing) {
    run('INSERT INTO gateway_wallets(user_id, balance_paise, updated_at) VALUES(?,?,?)', userId, delta, Date.now())
  } else {
    run(
      'UPDATE gateway_wallets SET balance_paise = balance_paise + ?, updated_at = ? WHERE user_id = ?',
      delta,
      Date.now(),
      userId,
    )
  }
  run(
    `INSERT INTO gateway_ledger(id, user_id, delta_paise, reason, ref_type, ref_id, created_at)
     VALUES(?,?,?,?,?,?,?)`,
    'led_' + randomUUID(),
    userId,
    delta,
    reason,
    refType,
    refId,
    Date.now(),
  )
}

function internalConnections(userId: string) {
  return many<any>(
    `SELECT c.id, c.provider, c.external_id, c.connected_at, c.accepted_at, c.request_id,
      e.phone, e.account_ref, e.holder_name, e.source, e.verified, e.state AS account_state
     FROM user_connections c JOIN external_identities e ON e.id = c.external_id
     WHERE c.user_id = ? AND c.state = 'ACTIVE' AND e.state = 'ACTIVE'
     ORDER BY c.connected_at DESC`,
    userId,
  )
}

function publicConnection(row: any) {
  return {
    id: row.id,
    provider: row.provider,
    provider_label: PROVIDER_LABEL[row.provider as Provider],
    state: 'ACTIVE',
    connected_at: row.connected_at,
    accepted_at: row.accepted_at || row.connected_at,
    request_id: row.request_id || null,
    phone_masked: mask(row.phone),
    account_ref_masked: mask(row.account_ref),
    holder_name: row.holder_name,
    source: row.source || 'PARTNER',
    verified: row.verified === 1,
    note:
      row.source === 'NADI_ADMIN'
        ? 'Accepted inside the SNSX Bank / Nadi app. Nadi Admin is the source of truth; local sandbox connection only.'
        : 'Accepted in the local partner bridge. Local sandbox connection only.',
  }
}

function connectionRequestView(row: any) {
  return {
    id: row.id,
    request_ref: row.request_ref,
    user_id: row.user_id,
    user_name: row.user_name || null,
    business_name: row.business_name || null,
    user_phone_masked: row.user_phone ? mask(row.user_phone) : null,
    provider: row.provider,
    provider_label: PROVIDER_LABEL[row.provider as Provider],
    external_id: row.external_id,
    account_ref_masked: mask(row.account_ref),
    holder_name: row.holder_name || null,
    phone_masked: mask(row.phone),
    status: row.status,
    note: row.note || '',
    requested_at: row.requested_at,
    decided_at: row.decided_at || null,
    decision_reason: row.decision_reason || null,
    decided_by: row.decided_by || null,
    channel: row.channel || 'PARTNER_WEB',
    remote_request_id: row.remote_request_id || null,
  }
}

function loadRequest(id: string) {
  return one<any>(
    `SELECT r.*, u.name AS user_name, u.business_name, u.phone AS user_phone,
      e.account_ref, e.holder_name
     FROM gateway_connection_requests r
     JOIN gateway_users u ON u.id = r.user_id
     JOIN external_identities e ON e.id = r.external_id
     WHERE r.id = ?`,
    id,
  )
}

function parsePhoto(photo: any) {
  if (!photo) return { name: null, mime: null, data: null }
  if (typeof photo !== 'string') throw new AppError('photo must be a base64 data URL string')
  const match = /^data:([^;,]+);base64,(.+)$/.exec(photo)
  if (!match) throw new AppError('photo must be a base64 data URL')
  if (!ALLOWED_PHOTO_MIMES.includes(match[1])) {
    throw new AppError('photo must be PNG, JPEG, WebP or GIF')
  }
  const data = Buffer.from(match[2], 'base64')
  if (!data.length || data.length > MAX_PHOTO_BYTES) throw new AppError('photo too large (max 2 MB)')
  return { name: 'product-image', mime: match[1], data }
}

function linkView(row: any) {
  return {
    id: row.id,
    slug: row.slug,
    url: `/pay/${row.slug}`,
    merchant_id: row.merchant_id,
    amount_paise: row.amount_paise,
    product_name: row.product_name,
    description: row.description || '',
    settlement_provider: row.settlement_provider,
    settlement_provider_label: PROVIDER_LABEL[row.settlement_provider as Provider],
    settlement_account_ref_masked: mask(row.settlement_account_ref),
    settlement_holder_name: row.settlement_holder_name || null,
    conditions: JSON.parse(row.conditions_json || '[]'),
    state: row.state,
    customer_id: row.customer_id || null,
    product_id: row.product_id || null,
    created_at: row.created_at,
    expires_at: row.expires_at,
    signature: row.signature,
    photo_url: row.photo_data ? `/api/gateway/links/${row.slug}/photo` : null,
  }
}

function linkSignedFields(row: any) {
  return {
    id: row.id,
    slug: row.slug,
    merchant_id: row.merchant_id,
    amount_paise: row.amount_paise,
    product_name: row.product_name,
    description: row.description || '',
    settlement_provider: row.settlement_provider,
    settlement_connection_id: row.settlement_connection_id || undefined,
    settlement_account_ref: row.settlement_account_ref || undefined,
    settlement_holder_name: row.settlement_holder_name || undefined,
    created_at: row.created_at,
    expires_at: row.expires_at,
  }
}

function paymentSignedFields(row: any) {
  return {
    id: row.id,
    link_id: row.link_id,
    payer_id: row.payer_id,
    merchant_id: row.merchant_id,
    amount_paise: row.amount_paise,
    platform_fee_paise: row.platform_fee_paise,
    provider: row.provider,
    rail_ref: row.rail_ref,
    payer_connection_id: row.payer_connection_id || undefined,
    merchant_connection_id: row.merchant_connection_id || undefined,
    created_at: row.created_at,
  }
}

function requireMerchant(token: string) {
  const user = getUserByToken(token)
  if (user.role !== 'merchant') throw new AppError('merchant account required', 403, 'MERCHANT_ONLY')
  return user
}

/* -------------------------------------------------------------------------- */
/* Users, wallet and connections                                               */
/* -------------------------------------------------------------------------- */

export function getUser(id: string) {
  const row = one<any>(
    'SELECT id, phone, name, email, role, state, business_name, kyc_state, created_at FROM gateway_users WHERE id = ?',
    id,
  )
  if (!row) throw new AppError('user not found', 404, 'NOT_FOUND')
  return { ...row, phone_masked: mask(row.phone) }
}

export function getUserByToken(token: string) {
  const row = one<any>('SELECT id FROM gateway_users WHERE token = ? AND state = ?', token, 'ACTIVE')
  if (!row) throw new AppError('invalid gateway token', 401, 'UNAUTHORIZED')
  return getUser(row.id)
}

export function registerUser(input: any) {
  const { phone, name, email = null, role, business_name = null } = input ?? {}
  if (!phone || !name || !['merchant', 'customer'].includes(role)) {
    throw new AppError('phone, name and role (merchant|customer) are required')
  }
  if (!/^\+?[0-9]{8,15}$/.test(String(phone).replace(/[\s-]/g, ''))) {
    throw new AppError('phone must be 8–15 digits, optionally prefixed with +')
  }
  const normalisedPhone = String(phone).replace(/[\s-]/g, '')
  if (one('SELECT 1 FROM gateway_users WHERE phone = ?', normalisedPhone)) {
    throw new AppError('phone already registered — sign in instead', 409, 'DUPLICATE_PHONE')
  }
  const id = 'usr_' + randomUUID()
  const token = randomBytes(24).toString('hex')
  return transaction(() => {
    run(
      `INSERT INTO gateway_users(id, phone, name, email, role, token, state, business_name, kyc_state, created_at)
       VALUES(?,?,?,?,?,?,'ACTIVE',?, 'SANDBOX_VERIFIED', ?)`,
      id,
      normalisedPhone,
      name,
      email,
      role,
      token,
      business_name || name,
      Date.now(),
    )
    moveWallet(id, DEMO_CREDITS_PAISE, 'sandbox onboarding credit — no real money', 'onboarding', id)
    queueEvent('USER_REGISTERED', 'SNSX_FIN_SYSTEM', { user_id: id, role, phone: mask(normalisedPhone) })
    appendAudit(id, 'gateway_user_registered', id, { role, phone: mask(normalisedPhone) })
    return { id, user: getUser(id), token, wallet: walletFor(id) }
  })
}

export function loginUser(input: any) {
  const phone = input?.phone
  if (!phone) throw new AppError('phone is required')
  const normalised = String(phone).replace(/[\s-]/g, '')
  const row = one<any>('SELECT token FROM gateway_users WHERE phone = ? AND state = ?', normalised, 'ACTIVE')
  if (!row) throw new AppError('no account with that phone — register first', 404, 'NOT_FOUND')
  appendAudit(row.token, 'gateway_login', normalised, {})
  return { token: row.token, user: getUserByToken(row.token) }
}

export function walletFor(userId: string) {
  const row = one<any>('SELECT balance_paise, updated_at FROM gateway_wallets WHERE user_id = ?', userId)
  return {
    user_id: userId,
    balance_paise: row?.balance_paise ?? 0,
    sandbox: true,
    updated_at: row?.updated_at ?? null,
  }
}

export function me(token: string) {
  const user = getUserByToken(token)
  const integrationEnabled = isNadiIntegrationEnabled()
  return {
    user,
    wallet: walletFor(user.id),
    connections: listConnections(token),
    connection_requests: listConnectionRequests(token),
    available_accounts: availableAccounts(token),
    integration: {
      enabled: integrationEnabled,
      account_source: integrationEnabled ? 'NADI_ADMIN' : 'LOCAL_PARTNER_BRIDGE',
      approval_surface: integrationEnabled ? 'SNSX_BANK_APP_OR_NADI_APP' : 'LOCAL_PARTNER_BRIDGE',
    },
    notice: integrationEnabled
      ? 'Only real SNSX Bank / Nadi Pay accounts recorded by Nadi Admin for your registered phone are shown. Accept or reject every request inside the SNSX Bank or Nadi app.'
      : 'Only local bridge accounts registered with your exact Amanat phone are shown. The local partner bridge decides every request.',
  }
}

export function listConnections(token: string) {
  return internalConnections(getUserByToken(token).id).map(publicConnection)
}

export function availableAccounts(token: string) {
  const user = getUserByToken(token)
  const integrationEnabled = isNadiIntegrationEnabled()
  const accounts = many<any>(
    "SELECT * FROM external_identities WHERE state = 'ACTIVE' ORDER BY provider, partner_registered_at DESC",
  )
    .filter((account) => sameRegisteredPhone(account.phone, user.phone))
    .filter((account) => !integrationEnabled || account.source === 'NADI_ADMIN')
  const connections = internalConnections(user.id)
  return accounts.map((account) => {
    const connection = connections.find((c) => c.external_id === account.id) || null
    const providerConnection = connections.find((c) => c.provider === account.provider) || null
    const latest = one<any>(
      `SELECT * FROM gateway_connection_requests
       WHERE user_id = ? AND external_id = ? ORDER BY requested_at DESC LIMIT 1`,
      user.id,
      account.id,
    )
    let state = 'AVAILABLE'
    if (connection) state = 'CONNECTED'
    else if (latest?.status === 'PENDING') state = 'PENDING'
    else if (latest?.status === 'REJECTED') state = 'REJECTED'
    else if (providerConnection) state = 'BLOCKED'
    return {
      id: account.id,
      provider: account.provider,
      provider_label: PROVIDER_LABEL[account.provider as Provider],
      phone_masked: mask(account.phone),
      account_ref_masked: mask(account.account_ref),
      holder_name: account.holder_name,
      verified: account.verified === 1,
      source: account.source,
      registered_at: account.partner_registered_at || null,
      state,
      can_request: state === 'AVAILABLE' || state === 'REJECTED',
      connection_id: connection?.id || null,
      request_id: latest?.id || null,
      request_status: latest?.status || null,
      request_channel: latest?.channel || null,
      requested_at: latest?.requested_at || null,
      decided_at: latest?.decided_at || null,
      decision_reason: latest?.decision_reason || null,
      note:
        account.source === 'NADI_ADMIN'
          ? 'Real account recorded by Nadi Admin for your registered phone. Approve the request inside the SNSX Bank / Nadi app.'
          : 'This local bridge account is visible because its registered phone exactly matches your Amanat phone.',
    }
  })
}

function requestableAccount(token: string, input: any) {
  const user = getUserByToken(token)
  const externalId = input?.external_id
  if (!externalId) throw new AppError('external_id is required')
  const account = one<any>(
    "SELECT * FROM external_identities WHERE id = ? AND state = 'ACTIVE'",
    String(externalId),
  )
  if (!account) throw new AppError('account not found or inactive', 404, 'ACCOUNT_NOT_FOUND')
  if (!sameRegisteredPhone(account.phone, user.phone)) {
    throw new AppError(
      'this account is not registered with your Amanat phone — it cannot be requested',
      403,
      'PHONE_MISMATCH',
    )
  }
  const existing = internalConnections(user.id).find((c) => c.provider === account.provider)
  if (existing) {
    throw new AppError(
      'you already have an accepted connection for this provider — disconnect it first',
      409,
      'CONNECTION_EXISTS',
    )
  }
  const pending = one<any>(
    `SELECT id FROM gateway_connection_requests
     WHERE user_id = ? AND provider = ? AND status = 'PENDING' ORDER BY requested_at DESC LIMIT 1`,
    user.id,
    account.provider,
  )
  if (pending) {
    throw new AppError(
      'a connection request is already waiting for approval in the SNSX Bank / Nadi app',
      409,
      'REQUEST_PENDING',
    )
  }
  return { user, account }
}

function insertConnectionRequest(
  user: any,
  account: any,
  input: {
    requestId?: string
    requestRef?: string
    note?: string
    channel?: 'PARTNER_WEB' | 'NADI_APP'
    remoteRequestId?: string | null
  } = {},
) {
  const id = input.requestId || 'creq_' + randomUUID()
  const requestRef = input.requestRef || 'CR-' + randomBytes(5).toString('hex').toUpperCase()
  const note = String(input.note || '').slice(0, 280)
  const channel = input.channel || 'PARTNER_WEB'
  return transaction(() => {
    run(
      `INSERT INTO gateway_connection_requests
        (id, request_ref, user_id, provider, external_id, phone, status, note, requested_at,
         remote_request_id, channel)
       VALUES(?,?,?,?,?,?,'PENDING',?,?,?,?)`,
      id,
      requestRef,
      user.id,
      account.provider,
      account.id,
      channel === 'NADI_APP' ? `+91${nadiPhone(user.phone)}` : user.phone,
      note,
      Date.now(),
      input.remoteRequestId || null,
      channel,
    )
    const payload = {
      request_id: id,
      request_ref: requestRef,
      user_id: user.id,
      user_name: user.name,
      business_name: user.business_name || user.name,
      role: user.role,
      provider: account.provider,
      account_ref: mask(account.account_ref),
      channel,
      note,
    }
    if (channel !== 'NADI_APP') {
      queueEvent('CONNECTION_REQUESTED', APP_FOR_PROVIDER[account.provider as Provider], payload, account.id)
    }
    queueEvent('CONNECTION_REQUESTED', 'SNSX_FIN_SYSTEM', payload, account.id)
    appendAudit(user.id, 'gateway_connection_requested', id, {
      provider: account.provider,
      external_id: account.id,
      request_ref: requestRef,
      channel,
    })
    return connectionRequestView(loadRequest(id))
  })
}

export function requestConnection(token: string, input: any) {
  const { user, account } = requestableAccount(token, input)
  return insertConnectionRequest(user, account, { note: input?.note })
}

/**
 * Route-facing variant. Nadi-sourced accounts create the request inside Nadi
 * Admin first, then mirror it locally. Nothing is accepted here.
 */
export async function requestConnectionIntegrated(token: string, input: any) {
  const { user, account } = requestableAccount(token, input)
  if (account.source !== 'NADI_ADMIN') {
    return insertConnectionRequest(user, account, { note: input?.note })
  }
  if (!isNadiIntegrationEnabled()) {
    throw new AppError(
      'Nadi Admin integration is not configured; real SNSX/Nadi accounts cannot be requested',
      503,
      'NADI_NOT_CONFIGURED',
    )
  }
  const requestId = 'creq_' + randomUUID()
  const requestRef = 'CR-' + randomBytes(5).toString('hex').toUpperCase()
  let remote: any
  try {
    remote = await createNadiLinkRequest({
      amanatUserId: user.id,
      amanatName: user.business_name || user.name,
      amanatPhone: user.phone,
      provider: account.provider,
      remoteUserId: account.remote_user_id,
      remoteAccountId: account.provider === 'SNSX_BANK' ? account.remote_account_id : null,
      requestRef: requestId,
      note: String(input?.note || '').slice(0, 280),
    })
  } catch (error) {
    throw nadiFailure(error)
  }
  try {
    return insertConnectionRequest(user, account, {
      requestId,
      requestRef,
      note: input?.note,
      channel: 'NADI_APP',
      remoteRequestId: remote?.request?.id || null,
    })
  } catch (error) {
    if (remote?.request?.id) {
      void cancelNadiLinkRequest(String(remote.request.id)).catch(() => undefined)
    }
    throw error
  }
}

export function listConnectionRequests(token: string) {
  const user = getUserByToken(token)
  return many<any>(
    `SELECT r.*, u.name AS user_name, u.business_name, u.phone AS user_phone,
      e.account_ref, e.holder_name
     FROM gateway_connection_requests r
     JOIN gateway_users u ON u.id = r.user_id
     JOIN external_identities e ON e.id = r.external_id
     WHERE r.user_id = ? ORDER BY r.requested_at DESC LIMIT 200`,
    user.id,
  ).map(connectionRequestView)
}

export function cancelConnectionRequest(token: string, id: string) {
  const user = getUserByToken(token)
  const row = one<any>(
    "SELECT * FROM gateway_connection_requests WHERE id = ? AND user_id = ? AND status = 'PENDING'",
    id,
    user.id,
  )
  if (!row) throw new AppError('pending connection request not found', 404, 'NOT_FOUND')
  run(
    `UPDATE gateway_connection_requests
     SET status = 'CANCELLED', decided_at = ?, decided_by = 'REQUESTER', decision_reason = 'cancelled by requester'
     WHERE id = ?`,
    Date.now(),
    id,
  )
  const account = one<any>('SELECT * FROM external_identities WHERE id = ?', row.external_id)
  if (row.channel !== 'NADI_APP') {
    queueEvent('CONNECTION_REQUEST_CANCELLED', APP_FOR_PROVIDER[row.provider as Provider], {
      request_id: id,
      user_id: user.id,
    }, row.external_id)
  }
  appendAudit(user.id, 'gateway_connection_request_cancelled', id, {
    provider: row.provider,
    channel: row.channel || 'PARTNER_WEB',
    account_ref: mask(account?.account_ref),
  })
  return connectionRequestView(loadRequest(id))
}

/** Cancel locally only after Nadi Admin has cancelled the app-side request. */
export async function cancelConnectionRequestIntegrated(token: string, id: string) {
  const user = getUserByToken(token)
  const row = one<any>(
    "SELECT * FROM gateway_connection_requests WHERE id = ? AND user_id = ? AND status = 'PENDING'",
    id,
    user.id,
  )
  if (!row) throw new AppError('pending connection request not found', 404, 'NOT_FOUND')
  if (row.channel === 'NADI_APP' && row.remote_request_id) {
    try {
      await cancelNadiLinkRequest(String(row.remote_request_id))
    } catch (error) {
      throw nadiFailure(error)
    }
  }
  return cancelConnectionRequest(token, id)
}

/** Removed: direct phone entry is no longer part of the product. */
export function provisionIdentity(_token: string, _input: any): never {
  throw new AppError(
    'direct identity provisioning is disabled. Register the account in the partner app, then request the matching account shown in Amanat.',
    410,
    'PHONE_ENTRY_DISABLED',
  )
}

/** Removed: arbitrary phone connection is no longer part of the product. */
export function connectIdentity(_token: string, _input: any): never {
  throw new AppError(
    'connecting by typing a phone number is disabled. Only partner accounts already registered with your Amanat phone are shown, and the partner app must accept the request.',
    410,
    'PHONE_ENTRY_DISABLED',
  )
}

/* -------------------------------------------------------------------------- */
/* Partner app: SNSX Bank / Nadi Pay account side                              */
/* -------------------------------------------------------------------------- */

function partnerAccountRef(provider: Provider, phone: string, requested?: any) {
  if (requested) {
    const value = String(requested).trim().toUpperCase()
    if (!/^[A-Z0-9-]{6,32}$/.test(value)) {
      throw new AppError('account_ref must be 6–32 letters, digits or dashes')
    }
    return value
  }
  const prefix = provider === 'SNSX_BANK' ? 'SNSX-SB' : 'NADI-PAY'
  return `${prefix}-${sha256(`${provider}:${phone}`).slice(0, 10).toUpperCase()}`
}

function publicPartnerAccount(row: any) {
  return {
    id: row.id,
    provider: row.provider,
    provider_label: PROVIDER_LABEL[row.provider as Provider],
    phone_masked: mask(row.phone),
    account_ref: row.account_ref,
    account_ref_masked: mask(row.account_ref),
    holder_name: row.holder_name,
    state: row.state,
    source: row.source,
    verified: row.verified === 1,
    registered_at: row.partner_registered_at || null,
    opening_balance_paise: row.opening_balance_paise || 0,
    note: 'Partner-side app surface. Local sandbox bridge; no real bank API.',
  }
}

export function registerPartnerAccount(input: any) {
  const { provider, holder_name, pin } = input ?? {}
  if (!isProvider(provider)) throw new AppError('provider must be SNSX_BANK or NADI_PAY')
  if (!holder_name) throw new AppError('holder_name is required')
  const phone = normalisePhone(input?.phone)
  const existing = one<any>(
    'SELECT * FROM external_identities WHERE provider = ? AND phone = ?',
    provider,
    phone,
  )
  if (existing && existing.state === 'ACTIVE') {
    throw new AppError('an active partner account already exists for this provider and phone', 409, 'PARTNER_ACCOUNT_EXISTS')
  }
  const { salt, hash } = hashPartnerPin(pin)
  const token = 'ptok_' + randomBytes(24).toString('hex')
  const now = Date.now()
  const id = existing?.id || 'ext_' + randomUUID()
  const accountRef = partnerAccountRef(provider, phone, input?.account_ref)
  return transaction(() => {
    if (existing) {
      run(
        `UPDATE external_identities
         SET holder_name = ?, account_ref = ?, state = 'ACTIVE', source = 'PARTNER', verified = 1,
             pin_hash = ?, pin_salt = ?, partner_token = ?, partner_registered_at = ?, last_login_at = ?,
             created_by = NULL
         WHERE id = ?`,
        holder_name,
        accountRef,
        hash,
        salt,
        token,
        now,
        now,
        id,
      )
    } else {
      run(
        `INSERT INTO external_identities(id, provider, phone, account_ref, holder_name, state, source,
          created_by, verified, pin_hash, pin_salt, partner_token, partner_registered_at, last_login_at)
         VALUES(?,?,?,?,?,'ACTIVE','PARTNER',NULL,1,?,?,?,?,?)`,
        id,
        provider,
        phone,
        accountRef,
        holder_name,
        hash,
        salt,
        token,
        now,
        now,
      )
    }
    const row = one<any>('SELECT * FROM external_identities WHERE id = ?', id)
    queueEvent('PARTNER_ACCOUNT_REGISTERED', APP_FOR_PROVIDER[provider], {
      external_id: id,
      provider,
      phone: mask(phone),
      account_ref: mask(accountRef),
    }, id)
    appendAudit(id, 'partner_account_registered', id, { provider, phone: mask(phone) })
    return {
      token,
      account: publicPartnerAccount(row),
      note: 'Partner account created in the local SNSX/Nadi bridge. Use the same phone on Amanat to see it.',
    }
  })
}

export function loginPartnerAccount(input: any) {
  const { provider, pin } = input ?? {}
  if (!isProvider(provider)) throw new AppError('provider must be SNSX_BANK or NADI_PAY')
  const phone = normalisePhone(input?.phone)
  const row = one<any>(
    "SELECT * FROM external_identities WHERE provider = ? AND phone = ? AND state = 'ACTIVE'",
    provider,
    phone,
  )
  if (!row) throw new AppError('no active partner account for this provider and phone', 404, 'NOT_FOUND')
  if (!row.pin_hash || !row.pin_salt) {
    throw new AppError(
      'this partner account has no app credentials. Re-register it in the partner app first.',
      409,
      'PARTNER_APP_NOT_REGISTERED',
    )
  }
  if (!checkPartnerPin(pin, row.pin_salt, row.pin_hash)) {
    throw new AppError('invalid partner PIN', 401, 'INVALID_PARTNER_CREDENTIALS')
  }
  const token = 'ptok_' + randomBytes(24).toString('hex')
  run(
    'UPDATE external_identities SET partner_token = ?, last_login_at = ? WHERE id = ?',
    token,
    Date.now(),
    row.id,
  )
  appendAudit(row.id, 'partner_login', row.id, { provider })
  return { token, account: publicPartnerAccount(one<any>('SELECT * FROM external_identities WHERE id = ?', row.id)) }
}

export function getPartnerAccountByToken(token: string) {
  if (!token) throw new AppError('partner token required', 401, 'UNAUTHORIZED')
  const row = one<any>(
    "SELECT * FROM external_identities WHERE partner_token = ? AND state = 'ACTIVE'",
    token,
  )
  if (!row) throw new AppError('invalid or inactive partner session', 401, 'UNAUTHORIZED')
  return row
}

export function partnerMe(token: string) {
  const account = getPartnerAccountByToken(token)
  const connections = many<any>(
    `SELECT c.id AS connection_id, c.accepted_at, c.connected_at,
      u.id AS user_id, u.name, u.business_name, u.phone, u.role, u.kyc_state, u.state AS user_state,
      COALESCE((SELECT balance_paise FROM gateway_wallets w WHERE w.user_id = u.id), 0) AS wallet_balance_paise
     FROM user_connections c JOIN gateway_users u ON u.id = c.user_id
     WHERE c.external_id = ? AND c.state = 'ACTIVE'
     ORDER BY c.accepted_at DESC, c.connected_at DESC`,
    account.id,
  )
  const pending = many<any>(
    `SELECT r.*, u.name AS user_name, u.business_name, u.phone AS user_phone
     FROM gateway_connection_requests r JOIN gateway_users u ON u.id = r.user_id
     WHERE r.external_id = ? AND r.status = 'PENDING'
     ORDER BY r.requested_at DESC`,
    account.id,
  )
  const decisions = many<any>(
    `SELECT r.*, u.name AS user_name, u.business_name, u.phone AS user_phone
     FROM gateway_connection_requests r JOIN gateway_users u ON u.id = r.user_id
     WHERE r.external_id = ? ORDER BY r.requested_at DESC LIMIT 50`,
    account.id,
  )
  const collections = many<any>(
    `SELECT s.id AS settlement_id, s.payment_id, s.amount_paise, s.state AS settlement_state, s.created_at,
      p.state AS payment_state, p.rail_ref, p.provider AS payment_provider, p.merchant_id,
      p.payer_name AS receipt_payer_name, p.payer_email, p.payer_phone, p.payment_mode, p.receipt_ref,
      l.product_name, l.slug, u.id AS payer_id, u.name AS user_payer_name
     FROM gateway_settlements s
     JOIN gateway_payments p ON p.id = s.payment_id
     JOIN payment_links l ON l.id = p.link_id
     LEFT JOIN gateway_users u ON u.id = p.payer_id
     WHERE s.external_id = ? ORDER BY s.created_at DESC LIMIT 200`,
    account.id,
  )
  const payouts = many<any>(
    `SELECT po.*, u.name AS merchant_name, u.business_name
     FROM gateway_payouts po JOIN gateway_users u ON u.id = po.merchant_id
     WHERE po.external_id = ? ORDER BY po.created_at DESC LIMIT 200`,
    account.id,
  )
  const grossCollected = collections
    .filter((row) => row.payment_state !== 'REFUNDED' || row.settlement_state === 'SETTLED')
    .reduce((sum, row) => sum + row.amount_paise, 0)
  const refunded = collections
    .filter((row) => row.payment_state === 'REFUNDED')
    .reduce((sum, row) => sum + row.amount_paise, 0)
  const netCollected = collections
    .filter((row) => row.payment_state === 'SETTLED')
    .reduce((sum, row) => sum + row.amount_paise, 0)
  const payoutsPaise = payouts.reduce((sum, row) => sum + row.amount_paise, 0)
  const transactions = [
    ...collections.map((row) => ({
      id: row.settlement_id,
      kind: 'COLLECTION',
      direction: 'CREDIT',
      title: row.product_name,
      counterparty: row.receipt_payer_name || row.user_payer_name || 'Guest payer',
      payer_email: row.payer_email || null,
      payer_phone_masked: row.payer_phone ? mask(row.payer_phone) : null,
      merchant_id: row.merchant_id,
      amount_paise: row.amount_paise,
      state: row.payment_state,
      rail_ref: row.rail_ref,
      created_at: row.created_at,
    })),
    ...payouts.map((row) => ({
      id: row.id,
      kind: 'PAYOUT',
      direction: 'CREDIT',
      title: 'Payout credited from Amanat',
      counterparty: row.business_name || row.merchant_name,
      merchant_id: row.merchant_id,
      amount_paise: row.amount_paise,
      state: row.state,
      rail_ref: row.rail_ref,
      created_at: row.created_at,
    })),
  ].sort((a, b) => b.created_at - a.created_at)
  return {
    account: publicPartnerAccount(account),
    linked_merchants: connections.map((row) => ({
      connection_id: row.connection_id,
      user_id: row.user_id,
      name: row.name,
      business_name: row.business_name,
      phone_masked: mask(row.phone),
      role: row.role,
      kyc_state: row.kyc_state,
      state: row.user_state,
      wallet_balance_paise: row.wallet_balance_paise,
      accepted_at: row.accepted_at || row.connected_at,
    })),
    pending_requests: pending.map((row) => ({
      ...connectionRequestView(row),
      account_ref_masked: mask(account.account_ref),
      holder_name: account.holder_name,
    })),
    request_history: decisions.map((row) => ({
      ...connectionRequestView(row),
      account_ref_masked: mask(account.account_ref),
      holder_name: account.holder_name,
    })),
    collections: collections.map((row) => ({
      id: row.settlement_id,
      payment_id: row.payment_id,
      product_name: row.product_name,
      payer_name: row.receipt_payer_name || row.user_payer_name || 'Guest payer',
      payer_email: row.payer_email || null,
      payer_phone_masked: row.payer_phone ? mask(row.payer_phone) : null,
      payment_mode: row.payment_mode || null,
      receipt_ref: row.receipt_ref || null,
      amount_paise: row.amount_paise,
      payment_state: row.payment_state,
      settlement_state: row.settlement_state,
      rail_ref: row.rail_ref,
      created_at: row.created_at,
    })),
    payouts: payouts.map((row) => ({
      ...row,
      merchant_name: row.business_name || row.merchant_name,
    })),
    transactions,
    stats: {
      linked_merchants: connections.length,
      pending_requests: pending.length,
      gross_collected_paise: grossCollected,
      net_collected_paise: netCollected,
      refunded_paise: refunded,
      payouts_paise: payoutsPaise,
      account_balance_paise: (account.opening_balance_paise || 0) + payoutsPaise,
      pending_with_amanat_paise: connections.reduce((sum, row) => sum + row.wallet_balance_paise, 0),
    },
    notice:
      'Partner-side local bridge. In production these requests, balances and collections are shown inside the SNSX Bank/Nadi Pay app through authenticated partner APIs.',
  }
}

export function acceptPartnerRequest(token: string, id: string) {
  const account = getPartnerAccountByToken(token)
  const request = loadRequest(id)
  if (!request || request.external_id !== account.id) {
    throw new AppError('connection request not found for this partner account', 404, 'NOT_FOUND')
  }
  if (request.status !== 'PENDING') {
    throw new AppError('connection request is no longer pending', 409, 'REQUEST_NOT_PENDING')
  }
  const user = one<any>('SELECT * FROM gateway_users WHERE id = ? AND state = ?', request.user_id, 'ACTIVE')
  if (!user) throw new AppError('the requesting Amanat account is not active', 409, 'REQUESTER_INACTIVE')
  const existing = one<any>(
    "SELECT id FROM user_connections WHERE user_id = ? AND provider = ? AND state = 'ACTIVE'",
    request.user_id,
    request.provider,
  )
  if (existing) throw new AppError('this Amanat account already has an accepted connection for the provider', 409, 'CONNECTION_EXISTS')
  const now = Date.now()
  const connectionId = 'conn_' + randomUUID()
  return transaction(() => {
    run(
      `INSERT INTO user_connections(id, user_id, provider, external_id, state, connected_at, request_id, accepted_at)
       VALUES(?,?,?,?,'ACTIVE',?,?,?)`,
      connectionId,
      request.user_id,
      request.provider,
      request.external_id,
      now,
      request.id,
      now,
    )
    run(
      `UPDATE gateway_connection_requests
       SET status = 'ACCEPTED', decided_at = ?, decided_by = 'PARTNER_APP', decision_reason = NULL
       WHERE id = ?`,
      now,
      request.id,
    )
    const payload = {
      request_id: request.id,
      connection_id: connectionId,
      user_id: request.user_id,
      provider: request.provider,
      account_ref: mask(account.account_ref),
      accepted_at: now,
    }
    queueEvent('CONNECTION_ACCEPTED', APP_FOR_PROVIDER[account.provider as Provider], payload, account.id)
    queueEvent('CONNECTION_ACCEPTED', 'SNSX_FIN_SYSTEM', payload, account.id)
    appendAudit(account.id, 'partner_connection_accepted', request.id, {
      user_id: request.user_id,
      provider: request.provider,
    })
    appendAudit(request.user_id, 'gateway_connection_accepted', connectionId, {
      provider: request.provider,
      external_id: request.external_id,
    })
    const created = internalConnections(request.user_id).find((row) => row.id === connectionId)
    return {
      request: connectionRequestView(loadRequest(request.id)),
      connection: created ? publicConnection(created) : null,
      linked_merchant: {
        user_id: user.id,
        name: user.name,
        business_name: user.business_name || user.name,
        accepted_at: now,
      },
      note: 'Approved in the partner app. The Amanat account can now use this account for payouts and payments.',
    }
  })
}

export function rejectPartnerRequest(token: string, id: string, reason = 'rejected in partner app') {
  const account = getPartnerAccountByToken(token)
  const request = loadRequest(id)
  if (!request || request.external_id !== account.id) {
    throw new AppError('connection request not found for this partner account', 404, 'NOT_FOUND')
  }
  if (request.status !== 'PENDING') {
    throw new AppError('connection request is no longer pending', 409, 'REQUEST_NOT_PENDING')
  }
  const now = Date.now()
  return transaction(() => {
    run(
      `UPDATE gateway_connection_requests
       SET status = 'REJECTED', decided_at = ?, decided_by = 'PARTNER_APP', decision_reason = ?
       WHERE id = ?`,
      now,
      String(reason).slice(0, 280) || 'rejected in partner app',
      request.id,
    )
    const payload = {
      request_id: request.id,
      user_id: request.user_id,
      provider: request.provider,
      reason: String(reason).slice(0, 280),
    }
    queueEvent('CONNECTION_REJECTED', APP_FOR_PROVIDER[account.provider as Provider], payload, account.id)
    queueEvent('CONNECTION_REJECTED', 'SNSX_FIN_SYSTEM', payload, account.id)
    appendAudit(account.id, 'partner_connection_rejected', request.id, {
      user_id: request.user_id,
      provider: request.provider,
      reason,
    })
    appendAudit(request.user_id, 'gateway_connection_rejected', request.id, {
      provider: request.provider,
      reason,
    })
    return connectionRequestView(loadRequest(request.id))
  })
}

export function logoutPartnerAccount(token: string) {
  const account = getPartnerAccountByToken(token)
  run('UPDATE external_identities SET partner_token = NULL WHERE id = ?', account.id)
  appendAudit(account.id, 'partner_logout', account.id, {})
  return { ok: true }
}

export function disconnectIdentity(token: string, id: string) {
  const user = getUserByToken(token)
  const row = one<any>("SELECT * FROM user_connections WHERE id = ? AND state = 'ACTIVE'", id)
  if (!row || row.user_id !== user.id) throw new AppError('connection not found', 404, 'NOT_FOUND')
  const request = row.request_id
    ? one<any>('SELECT channel FROM gateway_connection_requests WHERE id = ?', row.request_id)
    : null
  run("UPDATE user_connections SET state = 'DISCONNECTED' WHERE id = ?", id)
  if (request?.channel !== 'NADI_APP') {
    queueEvent('CONNECTION_DISCONNECTED', APP_FOR_PROVIDER[row.provider as Provider], {
      user_id: user.id,
      connection_id: id,
      by: 'MERCHANT',
    }, row.external_id)
  }
  appendAudit(user.id, 'gateway_identity_disconnected', id, {
    provider: row.provider,
    channel: request?.channel || 'PARTNER_WEB',
  })
  return { id, state: 'DISCONNECTED' }
}

/** Revoke the app-side link first, then remove the local connection. */
export async function disconnectIdentityIntegrated(token: string, id: string) {
  const user = getUserByToken(token)
  const row = one<any>("SELECT * FROM user_connections WHERE id = ? AND state = 'ACTIVE'", id)
  if (!row || row.user_id !== user.id) throw new AppError('connection not found', 404, 'NOT_FOUND')
  const request = row.request_id
    ? one<any>('SELECT * FROM gateway_connection_requests WHERE id = ?', row.request_id)
    : null
  if (request?.channel === 'NADI_APP' && request.remote_request_id) {
    try {
      await revokeNadiLinkRequest(String(request.remote_request_id))
    } catch (error) {
      throw nadiFailure(error)
    }
  }
  return disconnectIdentity(token, id)
}

export function topup(token: string, input: any) {
  const user = getUserByToken(token)
  const amount = input?.amount_paise
  if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_TOPUP_PAISE) {
    throw new AppError(`amount_paise must be between 1 and ${MAX_TOPUP_PAISE}`)
  }
  return transaction(() => {
    moveWallet(user.id, amount, 'sandbox wallet credit — no real money', 'topup', user.id)
    appendAudit(user.id, 'gateway_sandbox_topup', user.id, { amount_paise: amount })
    return walletFor(user.id)
  })
}

export function ledgerFor(token: string) {
  const user = getUserByToken(token)
  return many<any>('SELECT * FROM gateway_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 200', user.id)
}

/* -------------------------------------------------------------------------- */
/* Products and customers                                                      */
/* -------------------------------------------------------------------------- */

export function createProduct(token: string, input: any) {
  const user = requireMerchant(token)
  const { name, description = '', amount_paise } = input ?? {}
  if (!name) throw new AppError('name is required')
  if (!Number.isInteger(amount_paise) || amount_paise <= 0) throw new AppError('positive amount_paise is required')
  const photo = parsePhoto(input.photo)
  const id = 'prod_' + randomUUID()
  run(
    `INSERT INTO gateway_products(id, merchant_id, name, description, amount_paise, photo_name, photo_mime, photo_data, state, created_at)
     VALUES(?,?,?,?,?,?,?,?,'ACTIVE',?)`,
    id,
    user.id,
    name,
    description,
    amount_paise,
    photo.name,
    photo.mime,
    photo.data,
    Date.now(),
  )
  appendAudit(user.id, 'gateway_product_created', id, { amount_paise })
  return getProduct(id)
}

export function getProduct(id: string) {
  const row = one<any>('SELECT * FROM gateway_products WHERE id = ?', id)
  if (!row) throw new AppError('product not found', 404, 'NOT_FOUND')
  return {
    ...row,
    photo_data: undefined,
    photo_url: row.photo_data ? `/api/gateway/products/${row.id}/photo` : null,
  }
}

export function listProducts(token: string) {
  const user = requireMerchant(token)
  return many<any>(
    `SELECT id, merchant_id, name, description, amount_paise, photo_mime, state, created_at,
      CASE WHEN photo_data IS NULL THEN 0 ELSE 1 END AS has_photo
     FROM gateway_products WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 200`,
    user.id,
  ).map((row) => ({ ...row, photo_url: row.has_photo ? `/api/gateway/products/${row.id}/photo` : null }))
}

export function getProductPhoto(id: string) {
  const row = one<any>('SELECT photo_mime, photo_data FROM gateway_products WHERE id = ?', id)
  if (!row?.photo_data) throw new AppError('photo not found', 404, 'NOT_FOUND')
  return { mime: row.photo_mime || 'image/png', data: row.photo_data as Buffer }
}

export function archiveProduct(token: string, id: string) {
  const user = requireMerchant(token)
  const row = one<any>('SELECT * FROM gateway_products WHERE id = ?', id)
  if (!row || row.merchant_id !== user.id) throw new AppError('product not found', 404, 'NOT_FOUND')
  run("UPDATE gateway_products SET state = 'ARCHIVED' WHERE id = ?", id)
  return getProduct(id)
}

export function createCustomer(token: string, input: any) {
  const user = requireMerchant(token)
  const { name, phone = null, email = null, notes = null } = input ?? {}
  if (!name) throw new AppError('name is required')
  const id = 'cus_' + randomUUID()
  run(
    `INSERT INTO gateway_customers(id, merchant_id, name, phone, email, notes, created_at)
     VALUES(?,?,?,?,?,?,?)`,
    id,
    user.id,
    name,
    phone,
    email,
    notes,
    Date.now(),
  )
  appendAudit(user.id, 'gateway_customer_created', id, {})
  return getCustomer(id)
}

export function getCustomer(id: string) {
  const row = one<any>('SELECT * FROM gateway_customers WHERE id = ?', id)
  if (!row) throw new AppError('customer not found', 404, 'NOT_FOUND')
  const payments = many<any>(
    `SELECT p.id, p.amount_paise, p.state, p.provider, p.rail_ref, p.created_at, l.product_name
     FROM gateway_payments p JOIN payment_links l ON l.id = p.link_id
     WHERE p.customer_id = ? ORDER BY p.created_at DESC LIMIT 100`,
    id,
  )
  const paid = payments.filter((p) => p.state === 'SETTLED').reduce((sum, p) => sum + p.amount_paise, 0)
  return { ...row, payments, total_paid_paise: paid }
}

export function listCustomers(token: string) {
  const user = requireMerchant(token)
  return many<any>(
    `SELECT c.*,
      (SELECT COUNT(*) FROM gateway_payments p WHERE p.customer_id = c.id) AS payments,
      (SELECT COALESCE(SUM(amount_paise),0) FROM gateway_payments p WHERE p.customer_id = c.id AND p.state = 'SETTLED') AS paid_paise
     FROM gateway_customers c WHERE c.merchant_id = ? ORDER BY c.created_at DESC LIMIT 200`,
    user.id,
  )
}

/* -------------------------------------------------------------------------- */
/* Payment links                                                               */
/* -------------------------------------------------------------------------- */

export function createPaymentLink(token: string, input: any) {
  const user = requireMerchant(token)
  const {
    description: rawDescription,
    settlement_provider,
    conditions = [],
    valid_hours = 168,
    customer_id = null,
    product_id = null,
  } = input ?? {}
  let { amount_paise, product_name, description = rawDescription ?? '' } = input ?? {}
  if (typeof description !== 'string') throw new AppError('description must be a string')
  if (!isProvider(settlement_provider)) throw new AppError('settlement_provider must be SNSX_BANK or NADI_PAY')
  if (!Array.isArray(conditions)) throw new AppError('conditions must be an array')

  let product: any = null
  if (product_id) {
    product = one<any>('SELECT * FROM gateway_products WHERE id = ? AND merchant_id = ?', product_id, user.id)
    if (!product) throw new AppError('product not found', 404, 'NOT_FOUND')
    if (amount_paise === undefined) amount_paise = product.amount_paise
    if (!product_name) product_name = product.name
    if (!description) description = product.description || ''
  }
  if (!Number.isInteger(amount_paise) || amount_paise <= 0) throw new AppError('positive amount_paise is required')
  if (!product_name || typeof product_name !== 'string') throw new AppError('product_name is required')
  if (customer_id) {
    const customer = one<any>('SELECT 1 FROM gateway_customers WHERE id = ? AND merchant_id = ?', customer_id, user.id)
    if (!customer) throw new AppError('customer not found', 404, 'NOT_FOUND')
  }

  const settlementConnection = internalConnections(user.id).find((c) => c.provider === settlement_provider)
  if (!settlementConnection) {
    throw new AppError(
      `connect an accepted ${PROVIDER_LABEL[settlement_provider]} account first — the partner app must approve the request`,
      403,
      'SETTLEMENT_NOT_CONNECTED',
    )
  }

  const photo = input.photo
    ? parsePhoto(input.photo)
    : product?.photo_data
      ? { name: product.photo_name, mime: product.photo_mime, data: product.photo_data as Buffer }
      : { name: null, mime: null, data: null }
  const id = 'plink_' + randomUUID()
  const slug = randomBytes(9).toString('base64url')
  const createdAt = Date.now()
  const expiresAt = createdAt + Math.max(1, Number(valid_hours) || 168) * 3_600_000
  const fields = {
    id,
    slug,
    merchant_id: user.id,
    amount_paise,
    product_name,
    description,
    settlement_provider,
    settlement_connection_id: settlementConnection.id,
    settlement_account_ref: settlementConnection.account_ref,
    settlement_holder_name: settlementConnection.holder_name,
    created_at: createdAt,
    expires_at: expiresAt,
  }
  return transaction(() => {
    run(
      `INSERT INTO payment_links(id, slug, merchant_id, amount_paise, product_name, description,
        photo_name, photo_mime, photo_data, settlement_provider, conditions_json, state, signature,
        customer_id, product_id, settlement_external_id, settlement_connection_id, settlement_account_ref,
        settlement_holder_name, created_at, expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,'OPEN',?,?,?,?,?,?,?,?,?)`,
      id,
      slug,
      user.id,
      amount_paise,
      product_name,
      description,
      photo.name,
      photo.mime,
      photo.data,
      settlement_provider,
      canonical(conditions),
      signAsServer(DOMAIN.gateway, fields),
      customer_id,
      product_id,
      settlementConnection.external_id,
      settlementConnection.id,
      settlementConnection.account_ref,
      settlementConnection.holder_name,
      createdAt,
      expiresAt,
    )
    queueEvent('PAYMENT_LINK_CREATED', 'SNSX_FIN_SYSTEM', {
      link_id: id,
      slug,
      merchant_id: user.id,
      amount_paise,
      settlement_provider,
      settlement_connection_id: settlementConnection.id,
    })
    queueEvent('PAYMENT_LINK_CREATED', APP_FOR_PROVIDER[settlement_provider], {
      link_id: id,
      merchant_id: user.id,
      amount_paise,
      settlement_provider,
    }, settlementConnection.external_id)
    appendAudit(user.id, 'gateway_link_created', id, {
      amount_paise,
      settlement_provider,
      slug,
      settlement_connection_id: settlementConnection.id,
    })
    return linkView(one<any>('SELECT * FROM payment_links WHERE id = ?', id))
  })
}

export function duplicateLink(token: string, id: string) {
  const user = requireMerchant(token)
  const row = one<any>('SELECT * FROM payment_links WHERE id = ?', id)
  if (!row || row.merchant_id !== user.id) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  return createPaymentLink(token, {
    amount_paise: row.amount_paise,
    product_name: row.product_name,
    description: row.description,
    settlement_provider: row.settlement_provider,
    conditions: JSON.parse(row.conditions_json || '[]'),
    valid_hours: Math.max(1, Math.round(((row.expires_at || Date.now()) - Date.now()) / 3_600_000)),
    customer_id: row.customer_id,
    product_id: row.product_id,
    photo: row.photo_data
      ? `data:${row.photo_mime || 'image/png'};base64,${Buffer.from(row.photo_data).toString('base64')}`
      : undefined,
  })
}

export function listLinks(token: string) {
  const user = getUserByToken(token)
  if (user.role !== 'merchant') {
    // Customers only see links that belong to them. Never expose the full
    // open-link registry to a signed-in customer (or a merchant on the
    // checkout surface): that is a cross-account data leak.
    const rows = many<any>(
      `SELECT DISTINCT l.* FROM payment_links l
       LEFT JOIN gateway_payments p ON p.link_id = l.id AND p.payer_id = ?
       WHERE l.customer_id = ? OR p.id IS NOT NULL
       ORDER BY l.created_at DESC LIMIT 200`,
      user.id,
      user.id,
    )
    return rows.map(linkView)
  }
  const rows = many<any>(
    'SELECT * FROM payment_links WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 200',
    user.id,
  )
  return rows.map(linkView)
}

export function getLinkBySlug(slug: string) {
  const row = one<any>('SELECT * FROM payment_links WHERE slug = ?', slug)
  if (!row) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  const merchant = getUser(row.merchant_id)
  return {
    ...linkView(row),
    merchant_name: merchant.name,
    merchant_business: merchant.business_name || merchant.name,
    merchant_kyc: merchant.kyc_state,
    brand: 'SNSX Fin System · Amanat Pay Gateway',
    sandbox: true,
    real_money: false,
    fee_policy: '0% Amanat platform fee on UPI',
    payment_modes: CHECKOUT_MODES,
    qr_payload: linkQrPayload(row),
    payer_requirement:
      'Any person may pay, including another merchant and a person without an Amanat account. The phone must exactly match the SNSX Bank / Nadi Pay account, and the approval must happen inside that Android app.',
    settlement_status: row.settlement_connection_id
      ? 'ACCEPTED_PARTNER_CONNECTION'
      : 'LEGACY_LINK_WITHOUT_PARTNER_CONNECTION',
    notice:
      'Sandbox only: no real money or bank API. Netbanking approval happens only in the SNSX Bank app; Nadi notes and QR payments use signed note IDs with change returned as notes.',
  }
}

export function getLinkPhoto(slug: string) {
  const row = one<any>('SELECT photo_mime, photo_data FROM payment_links WHERE slug = ?', slug)
  if (!row?.photo_data) throw new AppError('photo not found', 404, 'NOT_FOUND')
  return { mime: row.photo_mime || 'image/png', data: row.photo_data as Buffer }
}

export function verifyLink(id: string) {
  const row = one<any>('SELECT * FROM payment_links WHERE id = ?', id)
  if (!row) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  return {
    ok: verifyAsServer(DOMAIN.gateway, linkSignedFields(row), row.signature),
    id,
    fields: linkSignedFields(row),
  }
}

export function closeLink(token: string, id: string) {
  const user = getUserByToken(token)
  const row = one<any>('SELECT * FROM payment_links WHERE id = ?', id)
  if (!row) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  if (row.merchant_id !== user.id) throw new AppError('only the link owner may close it', 403)
  return transaction(() => {
    run("UPDATE payment_links SET state = 'CLOSED' WHERE id = ?", id)
    queueEvent('PAYMENT_LINK_CLOSED', 'SNSX_FIN_SYSTEM', { link_id: id, merchant_id: user.id })
    appendAudit(user.id, 'gateway_link_closed', id, {})
    return linkView(one<any>('SELECT * FROM payment_links WHERE id = ?', id))
  })
}

/* -------------------------------------------------------------------------- */
/* Payments, refunds and receipts                                              */
/* -------------------------------------------------------------------------- */

export function getPayment(id: string) {
  const row = one<any>('SELECT * FROM gateway_payments WHERE id = ?', id)
  if (!row) throw new AppError('payment not found', 404, 'NOT_FOUND')
  const payer = one<any>('SELECT name, email FROM gateway_users WHERE id = ?', row.payer_id)
  const payerTxn = one<any>('SELECT id FROM gateway_payer_transactions WHERE payment_id = ?', id)
  return {
    ...row,
    account_ref_masked: mask(row.account_ref),
    settlement_account_ref_masked: mask(row.settlement_account_ref),
    payer_name: row.payer_name || payer?.name || 'Guest payer',
    payer_email: row.payer_email || payer?.email || null,
    payer_phone_masked: row.payer_phone ? mask(row.payer_phone) : null,
    payer_transaction_id: payerTxn?.id || null,
    merchant_name: getUser(row.merchant_id).name,
  }
}

export function payLink(token: string, input: any) {
  if (killSwitchOn()) throw new AppError('all payment rails disabled by kill switch', 503, 'RAILS_DISABLED')
  const user = getUserByToken(token)
  const slug = typeof input === 'string' ? input : input?.slug
  if (!slug) throw new AppError('slug is required')
  const rawKey = typeof input === 'object' ? input?.idempotency_key : null
  const idempotencyKey = rawKey ? `${user.id}:${String(rawKey)}` : null

  if (idempotencyKey) {
    const replay = one<any>('SELECT id FROM gateway_payments WHERE idempotency_key = ?', idempotencyKey)
    if (replay) return { ...payResult(replay.id), replayed: true }
  }

  const linkRow = one<any>('SELECT * FROM payment_links WHERE slug = ?', slug)
  if (!linkRow) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  if (linkRow.state !== 'OPEN') throw new AppError('payment link is closed', 409, 'LINK_CLOSED')
  if (linkRow.expires_at && Date.now() > linkRow.expires_at) throw new AppError('payment link expired', 409, 'LINK_EXPIRED')
  if (linkRow.merchant_id === user.id) {
    throw new AppError(
      'This is your own payment link. Ask the paying person to open it with their SNSX Bank / Nadi Pay phone.',
      403,
      'SELF_PAYMENT',
    )
  }
  // A customer-bound link may only be paid by that customer (or the same
  // registered phone). Other merchants and customers are not blocked by role.
  if (linkRow.customer_id) {
    const customer = one<any>('SELECT * FROM gateway_customers WHERE id = ?', linkRow.customer_id)
    if (customer) {
      const bound = customer.phone ? nadiPhone(customer.phone) === nadiPhone(user.phone) : customer.id === user.id
      if (!bound) {
        throw new AppError(
          'This link is bound to a specific customer. Open the new link sent to that customer, or ask the merchant to issue an unbound link.',
          403,
          'CUSTOMER_MISMATCH',
        )
      }
    }
  }

  const connections = internalConnections(user.id)
  if (!connections.length) {
    throw new AppError(
      'Your Amanat phone has no accepted SNSX Bank / Nadi Pay connection. In this checkout choose SNSX Bank netbanking or Nadi notes instead, or request a connection and approve it inside the partner app.',
      403,
      'NO_IDENTITY',
    )
  }
  let payerConnection = input?.connection_id
    ? connections.find((c) => c.id === String(input.connection_id))
    : undefined
  if (input?.connection_id && !payerConnection) {
    throw new AppError('the selected payer connection is not an accepted connection on your account', 403, 'CONNECTION_NOT_FOUND')
  }
  if (!payerConnection) {
    payerConnection =
      connections.find((c) => c.provider === linkRow.settlement_provider) || connections[0]
  }
  if (!linkRow.settlement_connection_id) {
    throw new AppError(
      'this payment link predates partner-approved settlement. Create a new link from an accepted settlement connection.',
      409,
      'LINK_REQUIRES_PARTNER_SETTLEMENT',
    )
  }
  const merchantSettlement = internalConnections(linkRow.merchant_id).find(
    (c) => c.id === linkRow.settlement_connection_id && c.provider === linkRow.settlement_provider,
  )
  if (!merchantSettlement) {
    throw new AppError(
      'the merchant settlement account is no longer accepted in the partner app. Payment is blocked.',
      409,
      'SETTLEMENT_CONNECTION_INACTIVE',
    )
  }
  const conditions = JSON.parse(linkRow.conditions_json || '[]') as any[]
  for (const condition of conditions) {
    if (condition.type === 'require_snsx_identity' && !connections.some((c) => c.provider === 'SNSX_BANK')) {
      throw new AppError('this link requires an SNSX Bank identity', 403, 'IDENTITY_REQUIRED')
    }
    if (condition.type === 'require_nadi_identity' && !connections.some((c) => c.provider === 'NADI_PAY')) {
      throw new AppError('this link requires a Nadi Pay identity', 403, 'IDENTITY_REQUIRED')
    }
    if (condition.type === 'max_payments') {
      const count = one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM gateway_payments WHERE link_id = ? AND state = 'SETTLED'",
        linkRow.id,
      )?.n ?? 0
      if (count >= Number(condition.limit || 0)) throw new AppError('payment limit reached for this link', 409, 'LINK_LIMIT')
    }
  }

  const wallet = walletFor(user.id)
  if (wallet.balance_paise < linkRow.amount_paise) {
    throw new AppError('insufficient sandbox wallet balance', 402, 'INSUFFICIENT_FUNDS')
  }

  const paymentId = 'pay_' + randomUUID()
  const payerTxnId = 'ptx_' + randomUUID()
  const railRef = 'SANDBOX-GW-' + randomUUID()
  const createdAt = Date.now()
  const payerName = String(input?.payer_name ?? input?.payerName ?? '').trim().slice(0, 80) || user.name
  const payerEmail = String(input?.payer_email ?? input?.payerEmail ?? '').trim().toLowerCase().slice(0, 160) || user.email || null
  const payerPhone = String(input?.payer_phone ?? input?.payerPhone ?? '').trim() || nadiPhone(user.phone)
  const fields = {
    id: paymentId,
    link_id: linkRow.id,
    payer_id: user.id,
    merchant_id: linkRow.merchant_id,
    amount_paise: linkRow.amount_paise,
    platform_fee_paise: 0,
    provider: payerConnection.provider,
    rail_ref: railRef,
    payer_connection_id: payerConnection.id,
    merchant_connection_id: merchantSettlement.id,
    created_at: createdAt,
  }

  return transaction(() => {
    moveWallet(user.id, -linkRow.amount_paise, `payment for ${linkRow.product_name}`, 'payment', paymentId)
    moveWallet(
      linkRow.merchant_id,
      linkRow.amount_paise,
      `settlement from ${user.name}`,
      'settlement',
      paymentId,
    )
    run(
      `INSERT INTO gateway_payments(id, link_id, slug, payer_id, payer_name, payer_email, payer_phone, merchant_id,
        amount_paise, platform_fee_paise, provider, account_ref, state, rail_ref, signature, idempotency_key, customer_id,
        payer_connection_id, payer_external_id, merchant_connection_id, merchant_external_id,
        settlement_account_ref, created_at, settled_at)
       VALUES(?,?,?,?,?,?,?,?,?,0,?,?,'SETTLED',?,?,?,?,?,?,?,?,?,?,?)`,
      paymentId,
      linkRow.id,
      linkRow.slug,
      user.id,
      payerName,
      payerEmail,
      payerPhone,
      linkRow.merchant_id,
      linkRow.amount_paise,
      payerConnection.provider,
      payerConnection.account_ref,
      railRef,
      signAsServer(DOMAIN.gateway, fields),
      idempotencyKey,
      linkRow.customer_id,
      payerConnection.id,
      payerConnection.external_id,
      merchantSettlement.id,
      merchantSettlement.external_id,
      merchantSettlement.account_ref,
      createdAt,
      createdAt,
    )
    const settlementId = 'gset_' + randomUUID()
    run(
      `INSERT INTO gateway_settlements(id, payment_id, merchant_id, amount_paise, provider, account_ref,
        connection_id, external_id, state, created_at)
       VALUES(?,?,?,?,?,?,?,?,'SETTLED',?)`,
      settlementId,
      paymentId,
      linkRow.merchant_id,
      linkRow.amount_paise,
      linkRow.settlement_provider,
      merchantSettlement.account_ref,
      merchantSettlement.id,
      merchantSettlement.external_id,
      createdAt,
    )
    run(
      `INSERT INTO gateway_payer_transactions(id, payer_id, payer_phone, payer_name, payer_email, payment_id,
        intent_ref, link_id, slug, merchant_id, amount_paise, provider, payment_mode, state,
        receipt_ref, rail_ref, created_at)
       VALUES(?,?,?,?,?,?,NULL,?,?,?,?,?,?,'SETTLED',?,?,?)`,
      payerTxnId,
      user.id,
      payerPhone,
      payerName,
      payerEmail,
      paymentId,
      linkRow.id,
      linkRow.slug,
      linkRow.merchant_id,
      linkRow.amount_paise,
      payerConnection.provider,
      'AMANAT_BALANCE',
      railRef,
      railRef,
      createdAt,
    )
    if (conditions.some((c) => c.type === 'single_use')) {
      run("UPDATE payment_links SET state = 'CLOSED' WHERE id = ?", linkRow.id)
    }
    queueEvent('PAYMENT_SETTLED', 'SNSX_FIN_SYSTEM', {
      payment_id: paymentId,
      link_id: linkRow.id,
      amount_paise: linkRow.amount_paise,
      rail_ref: railRef,
      settlement_id: settlementId,
      payer_connection_id: payerConnection.id,
      merchant_connection_id: merchantSettlement.id,
    })
    queueEvent('PAYMENT_DEBITED', APP_FOR_PROVIDER[payerConnection.provider], {
      payment_id: paymentId,
      user_id: user.id,
      amount_paise: linkRow.amount_paise,
      rail_ref: railRef,
      settlement_id: settlementId,
    }, payerConnection.external_id)
    queueEvent('COLLECTION_RECEIVED', APP_FOR_PROVIDER[merchantSettlement.provider], {
      payment_id: paymentId,
      settlement_id: settlementId,
      merchant_id: linkRow.merchant_id,
      payer_name: user.name,
      amount_paise: linkRow.amount_paise,
      rail_ref: railRef,
    }, merchantSettlement.external_id)
    appendAudit(user.id, 'gateway_payment_settled', paymentId, {
      link_id: linkRow.id,
      amount_paise: linkRow.amount_paise,
      provider: payerConnection.provider,
      payer_connection_id: payerConnection.id,
      merchant_connection_id: merchantSettlement.id,
    })
    return payResult(paymentId)
  })
}

function payResult(paymentId: string) {
  return {
    payment: getPayment(paymentId),
    settlement: one<any>('SELECT * FROM gateway_settlements WHERE payment_id = ?', paymentId),
    receipt_id: paymentId,
    verification_path: `/api/gateway/payments/${paymentId}/verify`,
    notice:
      'Sandbox credits only. Both the payer and merchant partner accounts had accepted the connection; no real bank debit occurred.',
  }
}

export function verifyPayment(id: string) {
  const row = one<any>('SELECT * FROM gateway_payments WHERE id = ?', id)
  if (!row) throw new AppError('payment not found', 404, 'NOT_FOUND')
  const ok = verifyAsServer(DOMAIN.gateway, paymentSignedFields(row), row.signature)
  return { ok, id, payment: getPayment(id), fields: paymentSignedFields(row) }
}

export function listPayments(token: string, filters: any = {}) {
  const user = getUserByToken(token)
  const userPhone = nadiPhone(user.phone)
  const where: string[] = ['(p.payer_id = ? OR p.merchant_id = ? OR pt.payer_phone = ? OR pu.phone = ? OR pu.phone = ?)']
  const params: any[] = [user.id, user.id, userPhone, user.phone, `+91${userPhone}`]
  if (filters.state) {
    where.push('p.state = ?')
    params.push(String(filters.state))
  }
  if (filters.provider) {
    where.push('p.provider = ?')
    params.push(String(filters.provider))
  }
  if (filters.q) {
    where.push('(p.id LIKE ? OR p.rail_ref LIKE ? OR l.product_name LIKE ?)')
    const like = `%${filters.q}%`
    params.push(like, like, like)
  }
  const limit = Math.min(200, Math.max(1, Number(filters.limit) || 100))
  params.push(limit)
  return many<any>(
    `SELECT p.id, p.link_id, p.slug, p.amount_paise, p.platform_fee_paise, p.provider, p.state, p.rail_ref,
      p.created_at, p.payer_id, p.merchant_id, p.customer_id, p.payer_name, p.payer_email, p.payer_phone,
      p.payment_mode, p.receipt_ref, pt.id AS payer_transaction_id, l.product_name
     FROM gateway_payments p JOIN payment_links l ON l.id = p.link_id
     LEFT JOIN gateway_users pu ON pu.id = p.payer_id
     LEFT JOIN gateway_payer_transactions pt ON pt.payment_id = p.id
     WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC LIMIT ?`,
    ...params,
  )
}

export function exportPaymentsCsv(token: string) {
  const rows = listPayments(token, { limit: 200 })
  const header = 'payment_id,product,payer_name,payer_email,payer_phone_masked,payer_transaction_id,amount_paise,platform_fee_paise,provider,state,rail_ref,created_at'
  const body = rows.map((p) =>
    [
      p.id,
      `"${String(p.product_name).replace(/"/g, '""')}"`,
      `"${String(p.payer_name || 'Guest payer').replace(/"/g, '""')}"`,
      `"${String(p.payer_email || '').replace(/"/g, '""')}"`,
      p.payer_phone ? `"${mask(p.payer_phone)}"` : '""',
      p.payer_transaction_id || '',
      p.amount_paise,
      p.platform_fee_paise,
      p.provider,
      p.state,
      p.rail_ref,
      new Date(p.created_at).toISOString(),
    ].join(','),
  )
  return header + '\n' + body.join('\n') + '\n'
}

export function refundPayment(token: string, id: string, reason = 'merchant refund') {
  const user = getUserByToken(token)
  const row = one<any>('SELECT * FROM gateway_payments WHERE id = ?', id)
  if (!row) throw new AppError('payment not found', 404, 'NOT_FOUND')
  if (row.merchant_id !== user.id) throw new AppError('only the merchant may refund this payment', 403)
  if (row.state === 'REFUNDED') return { ...payResult(id), already_refunded: true }
  if (row.state !== 'SETTLED') throw new AppError('only settled payments can be refunded', 409, 'PAYMENT_STATE')
  return transaction(() => {
    moveWallet(row.payer_id, row.amount_paise, `refund: ${reason}`, 'refund', id)
    moveWallet(row.merchant_id, -row.amount_paise, `refund: ${reason}`, 'refund', id)
    run("UPDATE gateway_payments SET state = 'REFUNDED' WHERE id = ?", id)
    run("UPDATE gateway_settlements SET state = 'REFUNDED' WHERE payment_id = ?", id)
    queueEvent('PAYMENT_REFUNDED', 'SNSX_FIN_SYSTEM', {
      payment_id: id,
      reason,
      amount_paise: row.amount_paise,
      payer_connection_id: row.payer_connection_id,
      merchant_connection_id: row.merchant_connection_id,
    })
    queueEvent('PAYMENT_CREDITED', APP_FOR_PROVIDER[row.provider as Provider], {
      payment_id: id,
      user_id: row.payer_id,
      amount_paise: row.amount_paise,
      reason,
    }, row.payer_external_id || null)
    queueEvent('COLLECTION_REFUNDED', APP_FOR_PROVIDER[(row.provider as Provider)], {
      payment_id: id,
      merchant_id: row.merchant_id,
      amount_paise: row.amount_paise,
      reason,
    }, row.merchant_external_id || null)
    appendAudit(user.id, 'gateway_payment_refunded', id, {
      reason,
      amount_paise: row.amount_paise,
      payer_connection_id: row.payer_connection_id,
      merchant_connection_id: row.merchant_connection_id,
    })
    return { ...payResult(id), already_refunded: false }
  })
}

/* -------------------------------------------------------------------------- */
/* Payouts                                                                     */
/* -------------------------------------------------------------------------- */

export function requestPayout(token: string, input: any) {
  const user = requireMerchant(token)
  const { amount_paise, connection_id } = input ?? {}
  if (!Number.isInteger(amount_paise) || amount_paise <= 0) throw new AppError('positive amount_paise is required')
  const connection = internalConnections(user.id).find((c) => c.id === connection_id)
  if (!connection) {
    throw new AppError(
      'choose an accepted settlement connection. Only partner accounts that approved your request can receive payouts.',
      404,
      'CONNECTION_NOT_FOUND',
    )
  }
  const wallet = walletFor(user.id)
  if (wallet.balance_paise < amount_paise) throw new AppError('insufficient sandbox wallet balance', 402, 'INSUFFICIENT_FUNDS')
  const id = 'pout_' + randomUUID()
  const railRef = 'SANDBOX-PAYOUT-' + randomUUID()
  return transaction(() => {
    moveWallet(user.id, -amount_paise, `payout to ${PROVIDER_LABEL[connection.provider as Provider]}`, 'payout', id)
    run(
      `INSERT INTO gateway_payouts(id, merchant_id, connection_id, provider, amount_paise, state, rail_ref,
        external_id, account_ref, created_at)
       VALUES(?,?,?,?,?,'PROCESSED',?,?,?,?)`,
      id,
      user.id,
      connection.id,
      connection.provider,
      amount_paise,
      railRef,
      connection.external_id,
      connection.account_ref,
      Date.now(),
    )
    queueEvent('PAYOUT_PROCESSED', APP_FOR_PROVIDER[connection.provider as Provider], {
      payout_id: id,
      merchant_id: user.id,
      merchant_name: user.business_name || user.name,
      amount_paise,
      rail_ref: railRef,
      account_ref: mask(connection.account_ref),
    }, connection.external_id)
    queueEvent('PAYOUT_PROCESSED', 'SNSX_FIN_SYSTEM', {
      payout_id: id,
      merchant_id: user.id,
      amount_paise,
      provider: connection.provider,
    }, connection.external_id)
    appendAudit(user.id, 'gateway_payout_processed', id, {
      amount_paise,
      provider: connection.provider,
      connection_id: connection.id,
      external_id: connection.external_id,
    })
    return getPayout(id)
  })
}

export function getPayout(id: string) {
  const row = one<any>('SELECT * FROM gateway_payouts WHERE id = ?', id)
  if (!row) throw new AppError('payout not found', 404, 'NOT_FOUND')
  return {
    ...row,
    provider_label: PROVIDER_LABEL[row.provider as Provider],
    account_ref_masked: mask(row.account_ref),
  }
}

export function listPayouts(token: string) {
  const user = getUserByToken(token)
  return many<any>(
    'SELECT * FROM gateway_payouts WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 200',
    user.id,
  ).map((row) => ({
    ...row,
    provider_label: PROVIDER_LABEL[row.provider as Provider],
    account_ref_masked: mask(row.account_ref),
  }))
}

/* -------------------------------------------------------------------------- */
/* Developer surface: API keys and webhooks                                    */
/* -------------------------------------------------------------------------- */

export function createApiKey(token: string, input: any) {
  const user = requireMerchant(token)
  const label = input?.label || 'Default test key'
  const keyId = 'key_test_' + randomBytes(6).toString('hex')
  const secret = 'sk_test_' + randomBytes(20).toString('hex')
  const id = 'key_' + randomUUID()
  run(
    `INSERT INTO gateway_api_keys(id, user_id, label, key_id, secret_hash, state, created_at)
     VALUES(?,?,?,?,?,'ACTIVE',?)`,
    id,
    user.id,
    label,
    keyId,
    sha256(secret),
    Date.now(),
  )
  appendAudit(user.id, 'gateway_api_key_created', id, { key_id: keyId })
  return {
    id,
    label,
    key_id: keyId,
    secret,
    state: 'ACTIVE',
    note: 'Copy the secret now. Only its hash is stored. Test mode only.',
  }
}

export function listApiKeys(token: string) {
  const user = requireMerchant(token)
  return many<any>(
    'SELECT id, label, key_id, state, created_at, last_used_at FROM gateway_api_keys WHERE user_id = ? ORDER BY created_at DESC',
    user.id,
  )
}

export function revokeApiKey(token: string, id: string) {
  const user = requireMerchant(token)
  const row = one<any>('SELECT * FROM gateway_api_keys WHERE id = ? AND user_id = ?', id, user.id)
  if (!row) throw new AppError('API key not found', 404, 'NOT_FOUND')
  run("UPDATE gateway_api_keys SET state = 'REVOKED' WHERE id = ?", id)
  appendAudit(user.id, 'gateway_api_key_revoked', id, { key_id: row.key_id })
  return { id, state: 'REVOKED' }
}

export function webhookEvents() {
  return WEBHOOK_EVENTS
}

export function createWebhook(token: string, input: any) {
  const user = requireMerchant(token)
  const { url, events = WEBHOOK_EVENTS } = input ?? {}
  if (!url || !/^https?:\/\//.test(String(url))) throw new AppError('a valid http(s) URL is required')
  if (!Array.isArray(events) || !events.length) throw new AppError('choose at least one event')
  const unknown = events.filter((e: string) => !WEBHOOK_EVENTS.includes(e))
  if (unknown.length) throw new AppError(`unknown events: ${unknown.join(', ')}`)
  const id = 'wh_' + randomUUID()
  const secret = 'whsec_' + randomBytes(18).toString('hex')
  run(
    `INSERT INTO gateway_webhooks(id, user_id, url, secret, events_json, state, created_at)
     VALUES(?,?,?,?,?,'ACTIVE',?)`,
    id,
    user.id,
    String(url),
    secret,
    canonical(events),
    Date.now(),
  )
  appendAudit(user.id, 'gateway_webhook_created', id, { url: String(url) })
  return { id, url, events, secret, state: 'ACTIVE', note: 'Sandbox webhook. Deliveries are simulated locally.' }
}

export function listWebhooks(token: string) {
  const user = requireMerchant(token)
  return many<any>(
    'SELECT id, url, events_json, state, created_at FROM gateway_webhooks WHERE user_id = ? ORDER BY created_at DESC',
    user.id,
  ).map((row) => ({ ...row, events: JSON.parse(row.events_json) }))
}

export function simulateWebhook(token: string, id: string, input: any) {
  const user = requireMerchant(token)
  const hook = one<any>('SELECT * FROM gateway_webhooks WHERE id = ? AND user_id = ?', id, user.id)
  if (!hook) throw new AppError('webhook not found', 404, 'NOT_FOUND')
  const eventType = input?.event_type || 'payment.settled'
  if (!WEBHOOK_EVENTS.includes(eventType)) throw new AppError('unknown event type')
  const payload = {
    event: eventType,
    created_at: Date.now(),
    data: {
      sandbox: true,
      merchant_id: user.id,
      example_payment_id: 'pay_example_' + randomBytes(4).toString('hex'),
      amount_paise: 49900,
      provider: 'SNSX_BANK',
    },
  }
  const signature = 'sha256=' + createHmac('sha256', hook.secret).update(canonical(payload)).digest('hex')
  const deliveryId = 'whd_' + randomUUID()
  run(
    `INSERT INTO gateway_webhook_deliveries(id, webhook_id, event_type, payload_json, signature, state, created_at)
     VALUES(?,?,?,?,?,'SIMULATED',?)`,
    deliveryId,
    id,
    eventType,
    canonical(payload),
    signature,
    Date.now(),
  )
  appendAudit(user.id, 'gateway_webhook_simulated', deliveryId, { webhook_id: id, event_type: eventType })
  return {
    id: deliveryId,
    webhook_id: id,
    event_type: eventType,
    payload,
    signature,
    state: 'SIMULATED',
    note: 'No outbound network call was made. Signature is a real HMAC-SHA256 over canonical JSON.',
  }
}

export function listWebhookDeliveries(token: string, id: string) {
  const user = requireMerchant(token)
  const hook = one<any>('SELECT 1 FROM gateway_webhooks WHERE id = ? AND user_id = ?', id, user.id)
  if (!hook) throw new AppError('webhook not found', 404, 'NOT_FOUND')
  return many<any>(
    'SELECT * FROM gateway_webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 100',
    id,
  ).map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }))
}

/* -------------------------------------------------------------------------- */
/* Dashboard, analytics and reports                                            */
/* -------------------------------------------------------------------------- */

export function merchantAnalytics(token: string) {
  const user = getUserByToken(token)
  if (user.role !== 'merchant') throw new AppError('only merchants can view analytics', 403)
  const row = one<any>(
    `SELECT COUNT(*) AS payments, COALESCE(SUM(amount_paise),0) AS gross_paise,
      COALESCE(SUM(CASE WHEN state='REFUNDED' THEN amount_paise ELSE 0 END),0) AS refunded_paise,
      COALESCE(AVG(amount_paise),0) AS avg_ticket_paise
     FROM gateway_payments WHERE merchant_id = ?`,
    user.id,
  )!
  const settled = one<{ n: number }>(
    "SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payments WHERE merchant_id = ? AND state = 'SETTLED'",
    user.id,
  )?.n ?? 0
  const payers = one<{ n: number }>(
    'SELECT COUNT(DISTINCT payer_id) AS n FROM gateway_payments WHERE merchant_id = ?',
    user.id,
  )?.n ?? 0
  const links = one<{ n: number }>(
    'SELECT COUNT(*) AS n FROM payment_links WHERE merchant_id = ?',
    user.id,
  )?.n ?? 0
  const customers = one<{ n: number }>(
    'SELECT COUNT(*) AS n FROM gateway_customers WHERE merchant_id = ?',
    user.id,
  )?.n ?? 0
  const byProvider = many<any>(
    'SELECT provider, COUNT(*) AS payments, COALESCE(SUM(amount_paise),0) AS paise FROM gateway_payments WHERE merchant_id = ? GROUP BY provider',
    user.id,
  )
  const byState = many<any>(
    'SELECT state, COUNT(*) AS payments, COALESCE(SUM(amount_paise),0) AS paise FROM gateway_payments WHERE merchant_id = ? GROUP BY state',
    user.id,
  )
  return {
    links_created: links,
    customers,
    payments: row.payments,
    unique_payers: payers,
    gross_paise: row.gross_paise,
    refunded_paise: row.refunded_paise,
    net_settled_paise: settled,
    avg_ticket_paise: Math.round(row.avg_ticket_paise),
    platform_fee_paise: 0,
    by_provider: byProvider,
    by_state: byState,
    sandbox: true,
  }
}

export function gatewayDashboard(token: string) {
  const user = getUserByToken(token)
  const wallet = walletFor(user.id)
  if (user.role !== 'merchant') {
    return {
      role: user.role,
      wallet,
      payments: listPayments(token, { limit: 10 }),
      notice: 'Customer view. Merchant analytics are not shown.',
    }
  }
  const analytics = merchantAnalytics(token)
  const payments = listPayments(token, { limit: 1000 })
  const links = listLinks(token)
  const now = Date.now()
  const day = 86_400_000
  const daily: Array<{ date: string; paise: number; payments: number }> = []
  for (let i = 13; i >= 0; i--) {
    const start = new Date(now - i * day)
    const key = start.toISOString().slice(0, 10)
    const slice = payments.filter((p) => new Date(p.created_at).toISOString().slice(0, 10) === key)
    daily.push({
      date: key,
      paise: slice.filter((p) => p.state === 'SETTLED').reduce((s, p) => s + p.amount_paise, 0),
      payments: slice.length,
    })
  }
  const topLinks = links
    .map((link) => {
      const slice = payments.filter((p) => p.link_id === link.id && p.state === 'SETTLED')
      return { ...link, collected_paise: slice.reduce((s, p) => s + p.amount_paise, 0), paid_count: slice.length }
    })
    .sort((a, b) => b.collected_paise - a.collected_paise)
    .slice(0, 5)
  const successRate = analytics.payments
    ? Math.round(((payments.filter((p) => p.state === 'SETTLED').length) / analytics.payments) * 100)
    : 0
  const connections = listConnections(token)
  const connectionRequests = listConnectionRequests(token)
  const available = availableAccounts(token)
  const pendingRequests = connectionRequests.filter((r) => r.status === 'PENDING')
  const rejectedRequests = connectionRequests.filter((r) => r.status === 'REJECTED')
  return {
    role: user.role,
    wallet,
    analytics: { ...analytics, success_rate: successRate },
    daily,
    recent_payments: payments.slice(0, 8),
    top_links: topLinks,
    connections,
    connection_requests: connectionRequests,
    available_accounts: available,
    payout_destinations: connections.map((c) => ({
      connection_id: c.id,
      provider: c.provider,
      provider_label: c.provider_label,
      account_ref_masked: c.account_ref_masked,
      holder_name: c.holder_name,
      accepted_at: c.accepted_at,
      request_id: c.request_id,
      state: 'ACCEPTED',
    })),
    onboarding: {
      account_created: true,
      identity_connected: connections.length > 0,
      identity_requested: connectionRequests.length > 0,
      first_link: links.length > 0,
      first_payment: payments.length > 0,
      api_key: listApiKeys(token).length > 0,
      webhook: listWebhooks(token).length > 0,
    },
    connection_summary: {
      accepted: connections.length,
      pending: pendingRequests.length,
      rejected: rejectedRequests.length,
      available: available.filter((a) => a.state === 'AVAILABLE').length,
    },
    notice:
      'Closed-loop sandbox. Connections exist only after the matching partner account accepts the request. No real money, no live bank API, no external app contact.',
  }
}

/* -------------------------------------------------------------------------- */
/* Admin visibility                                                            */
/* -------------------------------------------------------------------------- */

export function gatewayOverview() {
  const count = (sql: string, ...params: any[]) => one<{ n: number }>(sql, ...params)?.n ?? 0
  return {
    users: count('SELECT COUNT(*) AS n FROM gateway_users'),
    merchants: count("SELECT COUNT(*) AS n FROM gateway_users WHERE role = 'merchant'"),
    customers: count("SELECT COUNT(*) AS n FROM gateway_users WHERE role = 'customer'"),
    suspended_users: count("SELECT COUNT(*) AS n FROM gateway_users WHERE state != 'ACTIVE'"),
    partner_accounts: count("SELECT COUNT(*) AS n FROM external_identities WHERE state = 'ACTIVE' AND source = 'PARTNER'"),
    archived_identities: count("SELECT COUNT(*) AS n FROM external_identities WHERE state = 'ARCHIVED'"),
    legacy_identities: count("SELECT COUNT(*) AS n FROM external_identities WHERE source IN ('SEED','SELF_DECLARED')"),
    connections: count("SELECT COUNT(*) AS n FROM user_connections WHERE state = 'ACTIVE'"),
    pending_requests: count("SELECT COUNT(*) AS n FROM gateway_connection_requests WHERE status = 'PENDING'"),
    accepted_requests: count("SELECT COUNT(*) AS n FROM gateway_connection_requests WHERE status = 'ACCEPTED'"),
    rejected_requests: count("SELECT COUNT(*) AS n FROM gateway_connection_requests WHERE status = 'REJECTED'"),
    cancelled_requests: count("SELECT COUNT(*) AS n FROM gateway_connection_requests WHERE status = 'CANCELLED'"),
    products: count("SELECT COUNT(*) AS n FROM gateway_products WHERE state = 'ACTIVE'"),
    gateway_customers: count('SELECT COUNT(*) AS n FROM gateway_customers'),
    open_links: count("SELECT COUNT(*) AS n FROM payment_links WHERE state = 'OPEN'"),
    payments: count('SELECT COUNT(*) AS n FROM gateway_payments'),
    settled_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payments WHERE state = 'SETTLED'"),
    refunded_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payments WHERE state = 'REFUNDED'"),
    payouts_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payouts WHERE state = 'PROCESSED'"),
    wallet_balance_paise: count('SELECT COALESCE(SUM(balance_paise),0) AS n FROM gateway_wallets'),
    api_keys: count("SELECT COUNT(*) AS n FROM gateway_api_keys WHERE state = 'ACTIVE'"),
    webhooks: count("SELECT COUNT(*) AS n FROM gateway_webhooks WHERE state = 'ACTIVE'"),
    queued_app_events: count("SELECT COUNT(*) AS n FROM gateway_events WHERE state = 'QUEUED'"),
    sandbox_notice:
      'Closed-loop sandbox. Identity visibility is phone-matched, and every connection requires partner-app acceptance. No real money, no live bank API, no external app was contacted.',
  }
}

export type AdminTable =
  | 'users'
  | 'connections'
  | 'connection-requests'
  | 'identities'
  | 'partner-accounts'
  | 'products'
  | 'customers'
  | 'links'
  | 'payments'
  | 'payer-transactions'
  | 'settlements'
  | 'payouts'
  | 'api-keys'
  | 'webhooks'
  | 'events'

export function gatewayAdmin(table: AdminTable) {
  const queries: Record<AdminTable, string> = {
    users: `SELECT id, phone, name, email, role, state, business_name, kyc_state, created_at
      FROM gateway_users ORDER BY created_at DESC LIMIT 300`,
    connections: `SELECT c.id, c.user_id, c.request_id, c.provider, c.state, c.connected_at, c.accepted_at,
      e.phone, e.account_ref, e.holder_name, e.source, u.name AS user_name, u.business_name
      FROM user_connections c JOIN external_identities e ON e.id = c.external_id
      JOIN gateway_users u ON u.id = c.user_id ORDER BY c.connected_at DESC LIMIT 300`,
    'connection-requests': `SELECT r.*, u.name AS user_name, u.business_name, e.account_ref, e.holder_name
      FROM gateway_connection_requests r JOIN gateway_users u ON u.id = r.user_id
      JOIN external_identities e ON e.id = r.external_id
      ORDER BY r.requested_at DESC LIMIT 300`,
    identities: `SELECT id, provider, phone, account_ref, holder_name, state, source, verified, created_by,
      partner_registered_at, last_login_at FROM external_identities ORDER BY provider, phone LIMIT 400`,
    'partner-accounts': `SELECT id, provider, phone, account_ref, holder_name, state, source, verified,
      partner_registered_at, last_login_at, opening_balance_paise
      FROM external_identities WHERE source = 'PARTNER' ORDER BY partner_registered_at DESC LIMIT 300`,
    products: 'SELECT id, merchant_id, name, amount_paise, state, created_at FROM gateway_products ORDER BY created_at DESC LIMIT 200',
    customers: 'SELECT id, merchant_id, name, phone, email, created_at FROM gateway_customers ORDER BY created_at DESC LIMIT 200',
    links: `SELECT id, slug, merchant_id, amount_paise, product_name, settlement_provider, settlement_account_ref,
      settlement_connection_id, state, customer_id, created_at, expires_at FROM payment_links
      ORDER BY created_at DESC LIMIT 200`,
    payments: `SELECT p.*, l.product_name FROM gateway_payments p JOIN payment_links l ON l.id = p.link_id
      ORDER BY p.created_at DESC LIMIT 300`,
    'payer-transactions': `SELECT pt.*, u.name AS registered_payer_name FROM gateway_payer_transactions pt
      LEFT JOIN gateway_users u ON u.id = pt.payer_id ORDER BY pt.created_at DESC LIMIT 300`,
    settlements: 'SELECT * FROM gateway_settlements ORDER BY created_at DESC LIMIT 300',
    payouts: 'SELECT * FROM gateway_payouts ORDER BY created_at DESC LIMIT 300',
    'api-keys': 'SELECT id, user_id, label, key_id, state, created_at, last_used_at FROM gateway_api_keys ORDER BY created_at DESC LIMIT 200',
    webhooks: 'SELECT id, user_id, url, events_json, state, created_at FROM gateway_webhooks ORDER BY created_at DESC LIMIT 200',
    events: 'SELECT * FROM gateway_events ORDER BY created_at DESC LIMIT 300',
  }
  return many<any>(queries[table]).map((row) => {
    const copy: any = { ...row }
    if (typeof copy.phone === 'string') copy.phone = mask(copy.phone)
    if (typeof copy.payer_phone === 'string') copy.payer_phone_masked = mask(copy.payer_phone)
    if (copy.payer_phone) delete copy.payer_phone
    if (typeof copy.account_ref === 'string') copy.account_ref_masked = mask(copy.account_ref)
    if (copy.account_ref) delete copy.account_ref
    if (copy.token) delete copy.token
    if (copy.secret) delete copy.secret
    if (typeof copy.payload_json === 'string') copy.payload = JSON.parse(copy.payload_json)
    if (typeof copy.events_json === 'string') copy.events = JSON.parse(copy.events_json)
    return copy
  })
}

export function gatewayAdminBalances() {
  return many<any>(
    `SELECT u.id, u.name, u.business_name, u.phone, u.role, u.state,
      COALESCE(w.balance_paise,0) AS balance_paise,
      (SELECT COALESCE(SUM(amount_paise),0) FROM gateway_payments p
        WHERE p.merchant_id = u.id AND p.state = 'SETTLED') AS collected_paise,
      (SELECT COALESCE(SUM(amount_paise),0) FROM gateway_payments p
        WHERE p.payer_id = u.id AND p.state = 'SETTLED') AS paid_paise,
      (SELECT COALESCE(SUM(amount_paise),0) FROM gateway_payouts po
        WHERE po.merchant_id = u.id) AS payouts_paise,
      (SELECT COUNT(*) FROM user_connections c WHERE c.user_id = u.id AND c.state = 'ACTIVE') AS connections,
      (SELECT COUNT(*) FROM gateway_connection_requests r WHERE r.user_id = u.id AND r.status = 'PENDING') AS pending_requests
     FROM gateway_users u LEFT JOIN gateway_wallets w ON w.user_id = u.id
     ORDER BY balance_paise DESC, u.created_at DESC LIMIT 300`,
  ).map((row) => ({ ...row, phone: mask(row.phone) }))
}

export function gatewayAdminUser(id: string) {
  const user = one<any>('SELECT * FROM gateway_users WHERE id = ?', id)
  if (!user) throw new AppError('user not found', 404, 'NOT_FOUND')
  const connections = internalConnections(id).map(publicConnection)
  const requests = many<any>(
    `SELECT r.*, u.name AS user_name, u.business_name, e.account_ref, e.holder_name
     FROM gateway_connection_requests r JOIN gateway_users u ON u.id = r.user_id
     JOIN external_identities e ON e.id = r.external_id
     WHERE r.user_id = ? ORDER BY r.requested_at DESC LIMIT 200`,
    id,
  ).map(connectionRequestView)
  const matchingAccounts = many<any>(
    `SELECT id, provider, phone, account_ref, holder_name, state, source, verified, partner_registered_at
     FROM external_identities WHERE phone = ? ORDER BY provider`,
    user.phone,
  ).map((row) => ({
    id: row.id,
    provider: row.provider,
    provider_label: PROVIDER_LABEL[row.provider as Provider],
    phone_masked: mask(row.phone),
    account_ref_masked: mask(row.account_ref),
    holder_name: row.holder_name,
    state: row.state,
    source: row.source,
    verified: row.verified === 1,
    partner_registered_at: row.partner_registered_at || null,
  }))
  const payments = many<any>(
    `SELECT p.id, p.link_id, p.slug, p.amount_paise, p.platform_fee_paise, p.provider, p.state, p.rail_ref,
      p.payer_id, p.merchant_id, p.payer_connection_id, p.merchant_connection_id, p.created_at, l.product_name
     FROM gateway_payments p JOIN payment_links l ON l.id = p.link_id
     WHERE p.payer_id = ? OR p.merchant_id = ? ORDER BY p.created_at DESC LIMIT 200`,
    id,
    id,
  )
  const payouts = many<any>(
    'SELECT * FROM gateway_payouts WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 200',
    id,
  )
  const links = many<any>(
    'SELECT * FROM payment_links WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 200',
    id,
  ).map(linkView)
  const ledger = many<any>('SELECT * FROM gateway_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 200', id)
  const audit = many<any>(
    'SELECT seq, ts, actor, action, target, meta_json FROM audit_events WHERE actor = ? OR target = ? ORDER BY seq DESC LIMIT 200',
    id,
    id,
  ).map((row) => ({ ...row, meta: JSON.parse(row.meta_json) }))
  const { token: _token, phone: rawPhone, ...safeUser } = user
  return {
    // Operator reads are scrubbed: a dashboard credential never appears in an
    // admin response, and the phone is only ever shown masked.
    user: { ...safeUser, phone_masked: mask(rawPhone) },
    wallet: walletFor(id),
    connections,
    connection_requests: requests,
    matching_partner_accounts: matchingAccounts,
    payments,
    payouts,
    links,
    ledger,
    audit,
    notice: 'Operator read-only detail. Money movement stays closed-loop sandbox only.',
  }
}

export function gatewayAdminAction(action: string, input: any) {
  const actor = String(input?.actor || 'operator')
  if (action === 'suspend-user') {
    const id = String(input?.user_id || '')
    const user = one<any>('SELECT * FROM gateway_users WHERE id = ?', id)
    if (!user) throw new AppError('user not found', 404, 'NOT_FOUND')
    return transaction(() => {
      run("UPDATE gateway_users SET state = 'SUSPENDED' WHERE id = ?", id)
      run("UPDATE user_connections SET state = 'DISCONNECTED' WHERE user_id = ? AND state = 'ACTIVE'", id)
      run(
        `UPDATE gateway_connection_requests SET status = 'CANCELLED', decided_at = ?, decided_by = 'OPERATOR',
          decision_reason = 'account suspended by operator' WHERE user_id = ? AND status = 'PENDING'`,
        Date.now(),
        id,
      )
      appendAudit(actor, 'admin_user_suspended', id, { reason: input?.reason || null })
      return { ok: true, user_id: id, state: 'SUSPENDED' }
    })
  }
  if (action === 'reactivate-user') {
    const id = String(input?.user_id || '')
    const user = one<any>('SELECT * FROM gateway_users WHERE id = ?', id)
    if (!user) throw new AppError('user not found', 404, 'NOT_FOUND')
    run("UPDATE gateway_users SET state = 'ACTIVE' WHERE id = ?", id)
    appendAudit(actor, 'admin_user_reactivated', id, {})
    return { ok: true, user_id: id, state: 'ACTIVE' }
  }
  if (action === 'cancel-request') {
    const id = String(input?.request_id || '')
    const row = one<any>('SELECT * FROM gateway_connection_requests WHERE id = ?', id)
    if (!row) throw new AppError('connection request not found', 404, 'NOT_FOUND')
    if (row.status !== 'PENDING') throw new AppError('only pending requests can be cancelled', 409, 'REQUEST_NOT_PENDING')
    run(
      `UPDATE gateway_connection_requests SET status = 'CANCELLED', decided_at = ?, decided_by = 'OPERATOR',
        decision_reason = ? WHERE id = ?`,
      Date.now(),
      String(input?.reason || 'cancelled by operator').slice(0, 280),
      id,
    )
    queueEvent('CONNECTION_REQUEST_CANCELLED', APP_FOR_PROVIDER[row.provider as Provider], {
      request_id: id,
      user_id: row.user_id,
      by: 'OPERATOR',
    }, row.external_id)
    appendAudit(actor, 'admin_connection_request_cancelled', id, { user_id: row.user_id, provider: row.provider })
    return { ok: true, request_id: id, status: 'CANCELLED' }
  }
  if (action === 'disconnect-connection') {
    const id = String(input?.connection_id || '')
    const row = one<any>('SELECT * FROM user_connections WHERE id = ?', id)
    if (!row) throw new AppError('connection not found', 404, 'NOT_FOUND')
    run("UPDATE user_connections SET state = 'DISCONNECTED' WHERE id = ?", id)
    queueEvent('CONNECTION_DISCONNECTED', APP_FOR_PROVIDER[row.provider as Provider], {
      connection_id: id,
      user_id: row.user_id,
      by: 'OPERATOR',
    }, row.external_id)
    appendAudit(actor, 'admin_connection_disconnected', id, { user_id: row.user_id, provider: row.provider })
    return { ok: true, connection_id: id, state: 'DISCONNECTED' }
  }
  if (action === 'archive-partner-account') {
    const id = String(input?.external_id || '')
    const account = one<any>('SELECT * FROM external_identities WHERE id = ?', id)
    if (!account) throw new AppError('partner account not found', 404, 'NOT_FOUND')
    return transaction(() => {
      run("UPDATE external_identities SET state = 'ARCHIVED', partner_token = NULL WHERE id = ?", id)
      run("UPDATE user_connections SET state = 'DISCONNECTED' WHERE external_id = ? AND state = 'ACTIVE'", id)
      run(
        `UPDATE gateway_connection_requests SET status = 'CANCELLED', decided_at = ?, decided_by = 'OPERATOR',
          decision_reason = 'partner account archived by operator' WHERE external_id = ? AND status = 'PENDING'`,
        Date.now(),
        id,
      )
      appendAudit(actor, 'admin_partner_account_archived', id, { provider: account.provider })
      return { ok: true, external_id: id, state: 'ARCHIVED' }
    })
  }
  throw new AppError('unknown admin action', 400, 'UNKNOWN_ACTION')
}
