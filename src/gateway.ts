import { randomBytes, randomUUID } from 'node:crypto'
import { canonical, DOMAIN } from './crypto.ts'
import { AppError, appendAudit, killSwitchOn, signAsServer, verifyAsServer } from './core.ts'
import { many, one, run, transaction } from './db.ts'

/**
 * SNSX Fin System · Amanat Pay Gateway — closed-loop sandbox.
 *
 * Every identity, wallet and settlement below is local. No network call, no
 * real money, no bank/UPI integration and no claim of regulatory approval.
 */

const PROVIDERS = ['SNSX_BANK', 'NADI_PAY'] as const
type Provider = (typeof PROVIDERS)[number]

const APP_FOR_PROVIDER: Record<Provider, string> = {
  SNSX_BANK: 'SNSX_BANK_APP',
  NADI_PAY: 'NADI_PAY_APP',
}

const DEMO_CREDITS_PAISE = 500_000
const MAX_TOPUP_PAISE = 1_000_000
const MAX_PHOTO_BYTES = 2 * 1024 * 1024
const ALLOWED_PHOTO_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

function isProvider(value: any): value is Provider {
  return PROVIDERS.includes(value)
}

function mask(value: string | null | undefined) {
  if (!value) return '—'
  if (String(value).startsWith('SANDBOX-')) return value
  if (value.length <= 4) return '****'
  return `${value.slice(0, 2)}********${value.slice(-4)}`
}

/* -------------------------------------------------------------------------- */
/* Seed sandbox identities                                                     */
/* -------------------------------------------------------------------------- */

export function ensureSeedIdentities() {
  const seeds: Array<[string, Provider, string, string, string]> = [
    ['snsx_1', 'SNSX_BANK', '+919900000001', 'SNSX-SB-000001', 'SNSX Demo Customer'],
    ['snsx_2', 'SNSX_BANK', '+919900000002', 'SNSX-SB-000002', 'SNSX Demo Merchant'],
    ['nadi_1', 'NADI_PAY', '+919910000001', 'NADI-PAY-000001', 'Nadi Demo Customer'],
    ['nadi_2', 'NADI_PAY', '+919910000002', 'NADI-PAY-000002', 'Nadi Demo Merchant'],
  ]
  for (const [id, provider, phone, account_ref, holder_name] of seeds) {
    run(
      `INSERT OR IGNORE INTO external_identities(id, provider, phone, account_ref, holder_name, state)
       VALUES(?,?,?,?,?,'ACTIVE')`,
      id,
      provider,
      phone,
      account_ref,
      holder_name,
    )
  }
}

ensureSeedIdentities()

export function demoIdentities() {
  return many<any>(
    "SELECT provider, phone, account_ref, holder_name FROM external_identities WHERE state = 'ACTIVE' ORDER BY provider, phone",
  )
}

/* -------------------------------------------------------------------------- */
/* Internal helpers                                                            */
/* -------------------------------------------------------------------------- */

function queueEvent(eventType: string, targetApp: string, payload: any) {
  const id = 'evt_' + randomUUID()
  run(
    `INSERT INTO gateway_events(id, event_type, target_app, payload_json, state, created_at)
     VALUES(?,?,?,?,'QUEUED',?)`,
    id,
    eventType,
    targetApp,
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
    `SELECT c.id, c.provider, c.external_id, c.connected_at, e.phone, e.account_ref, e.holder_name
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
    state: 'ACTIVE',
    connected_at: row.connected_at,
    phone_masked: mask(row.phone),
    account_ref_masked: mask(row.account_ref),
    holder_name: row.holder_name,
    note: 'Local sandbox link. No external app or bank was contacted.',
  }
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
    conditions: JSON.parse(row.conditions_json || '[]'),
    state: row.state,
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
    created_at: row.created_at,
  }
}

/* -------------------------------------------------------------------------- */
/* Users, wallet and connections                                               */
/* -------------------------------------------------------------------------- */

export function getUser(id: string) {
  const row = one<any>(
    'SELECT id, phone, name, email, role, state, created_at FROM gateway_users WHERE id = ?',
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
  const { phone, name, email = null, role } = input ?? {}
  if (!phone || !name || !['merchant', 'customer'].includes(role)) {
    throw new AppError('phone, name and role (merchant|customer) are required')
  }
  if (one('SELECT 1 FROM gateway_users WHERE phone = ?', phone)) {
    throw new AppError('phone already registered', 409, 'DUPLICATE_PHONE')
  }
  const id = 'usr_' + randomUUID()
  const token = randomBytes(24).toString('hex')
  return transaction(() => {
    run(
      `INSERT INTO gateway_users(id, phone, name, email, role, token, state, created_at)
       VALUES(?,?,?,?,?,?,'ACTIVE',?)`,
      id,
      phone,
      name,
      email,
      role,
      token,
      Date.now(),
    )
    moveWallet(id, DEMO_CREDITS_PAISE, 'sandbox onboarding credit — no real money', 'onboarding', id)
    queueEvent('USER_REGISTERED', 'SNSX_FIN_SYSTEM', { user_id: id, role, phone: mask(phone) })
    appendAudit(id, 'gateway_user_registered', id, { role, phone: mask(phone) })
    return { id, user: getUser(id), token, wallet: walletFor(id) }
  })
}

export function loginUser(input: any) {
  const phone = input?.phone
  if (!phone) throw new AppError('phone is required')
  const row = one<any>('SELECT token FROM gateway_users WHERE phone = ? AND state = ?', phone, 'ACTIVE')
  if (!row) throw new AppError('user not registered', 404, 'NOT_FOUND')
  appendAudit(row.token, 'gateway_login', phone, {})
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
  return {
    user,
    wallet: walletFor(user.id),
    connections: listConnections(token),
    notice: 'Sandbox credits only. No real money, no live bank API, no RBI/NPCI approval claim.',
  }
}

export function listConnections(token: string) {
  return internalConnections(getUserByToken(token).id).map(publicConnection)
}

export function connectIdentity(token: string, input: any) {
  const user = getUserByToken(token)
  const { provider, phone } = input ?? {}
  if (!isProvider(provider)) throw new AppError('provider must be SNSX_BANK or NADI_PAY')
  if (!phone) throw new AppError('phone is required')
  const identity = one<any>(
    "SELECT * FROM external_identities WHERE provider = ? AND phone = ? AND state = 'ACTIVE'",
    provider,
    phone,
  )
  if (!identity) {
    throw new AppError('no active SNSX Bank / Nadi Pay sandbox identity for that phone', 404, 'IDENTITY_NOT_FOUND')
  }
  const id = 'conn_' + randomUUID()
  return transaction(() => {
    run(
      `INSERT INTO user_connections(id, user_id, provider, external_id, state, connected_at)
       VALUES(?,?,?,?,'ACTIVE',?)`,
      id,
      user.id,
      provider,
      identity.id,
      Date.now(),
    )
    queueEvent('IDENTITY_CONNECTED', APP_FOR_PROVIDER[provider], {
      user_id: user.id,
      connection_id: id,
      phone: mask(phone),
      account_ref: mask(identity.account_ref),
    })
    appendAudit(user.id, 'gateway_identity_connected', id, { provider, phone: mask(phone) })
    return {
      id,
      provider,
      state: 'ACTIVE',
      phone_masked: mask(phone),
      account_ref_masked: mask(identity.account_ref),
      note: 'Local sandbox link only. No external app or bank was contacted.',
    }
  })
}

export function disconnectIdentity(token: string, id: string) {
  const user = getUserByToken(token)
  const row = one<any>("SELECT * FROM user_connections WHERE id = ? AND state = 'ACTIVE'", id)
  if (!row || row.user_id !== user.id) throw new AppError('connection not found', 404, 'NOT_FOUND')
  run("UPDATE user_connections SET state = 'DISCONNECTED' WHERE id = ?", id)
  queueEvent('IDENTITY_DISCONNECTED', APP_FOR_PROVIDER[row.provider as Provider], {
    user_id: user.id,
    connection_id: id,
  })
  appendAudit(user.id, 'gateway_identity_disconnected', id, { provider: row.provider })
  return { id, state: 'DISCONNECTED' }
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
  return many<any>('SELECT * FROM gateway_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', user.id)
}

/* -------------------------------------------------------------------------- */
/* Payment links                                                               */
/* -------------------------------------------------------------------------- */

export function createPaymentLink(token: string, input: any) {
  const user = getUserByToken(token)
  if (user.role !== 'merchant') throw new AppError('only merchants can create payment links', 403)
  const {
    amount_paise,
    product_name,
    description = '',
    settlement_provider,
    conditions = [],
    valid_hours = 168,
  } = input ?? {}
  if (!Number.isInteger(amount_paise) || amount_paise <= 0) throw new AppError('positive amount_paise is required')
  if (!product_name || typeof product_name !== 'string') throw new AppError('product_name is required')
  if (typeof description !== 'string') throw new AppError('description must be a string')
  if (!isProvider(settlement_provider)) throw new AppError('settlement_provider must be SNSX_BANK or NADI_PAY')
  if (!Array.isArray(conditions)) throw new AppError('conditions must be an array')

  const hasSettlement = internalConnections(user.id).some((c) => c.provider === settlement_provider)
  if (!hasSettlement) throw new AppError('connect a matching settlement identity first', 403)

  const photo = parsePhoto(input.photo)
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
    created_at: createdAt,
    expires_at: expiresAt,
  }
  return transaction(() => {
    run(
      `INSERT INTO payment_links(id, slug, merchant_id, amount_paise, product_name, description,
        photo_name, photo_mime, photo_data, settlement_provider, conditions_json, state, signature, created_at, expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,'OPEN',?,?,?)`,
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
      createdAt,
      expiresAt,
    )
    queueEvent('PAYMENT_LINK_CREATED', 'SNSX_FIN_SYSTEM', {
      link_id: id,
      slug,
      merchant_id: user.id,
      amount_paise,
      settlement_provider,
    })
    appendAudit(user.id, 'gateway_link_created', id, { amount_paise, settlement_provider, slug })
    return linkView(one<any>('SELECT * FROM payment_links WHERE id = ?', id))
  })
}

export function listLinks(token: string) {
  const user = getUserByToken(token)
  const rows = user.role === 'merchant'
    ? many<any>('SELECT * FROM payment_links WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 200', user.id)
    : many<any>("SELECT * FROM payment_links WHERE state = 'OPEN' ORDER BY created_at DESC LIMIT 200")
  return rows.map(linkView)
}

export function getLinkBySlug(slug: string) {
  const row = one<any>('SELECT * FROM payment_links WHERE slug = ?', slug)
  if (!row) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  const merchant = getUser(row.merchant_id)
  return {
    ...linkView(row),
    merchant_name: merchant.name,
    brand: 'SNSX Fin System · Amanat Pay Gateway',
    sandbox: true,
    real_money: false,
    fee_policy: '0% Amanat platform fee on UPI-shaped payments',
    notice: 'Only registered users with a connected SNSX Bank or Nadi Pay sandbox identity can pay.',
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
  return {
    ...row,
    account_ref_masked: mask(row.account_ref),
    payer_name: getUser(row.payer_id).name,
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
  if (linkRow.merchant_id === user.id) throw new AppError('merchant cannot pay their own link', 403, 'SELF_PAYMENT')

  const connections = internalConnections(user.id)
  if (!connections.length) {
    throw new AppError('connect an SNSX Bank or Nadi Pay identity before paying', 403, 'NO_IDENTITY')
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

  const payerConnection = connections[0]
  const paymentId = 'pay_' + randomUUID()
  const railRef = 'SANDBOX-GW-' + randomUUID()
  const createdAt = Date.now()
  const fields = {
    id: paymentId,
    link_id: linkRow.id,
    payer_id: user.id,
    merchant_id: linkRow.merchant_id,
    amount_paise: linkRow.amount_paise,
    platform_fee_paise: 0,
    provider: payerConnection.provider,
    rail_ref: railRef,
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
      `INSERT INTO gateway_payments(id, link_id, slug, payer_id, merchant_id, amount_paise, platform_fee_paise,
        provider, account_ref, state, rail_ref, signature, idempotency_key, created_at, settled_at)
       VALUES(?,?,?,?,?,?,0,?,?,'SETTLED',?,?,?,?,?)`,
      paymentId,
      linkRow.id,
      linkRow.slug,
      user.id,
      linkRow.merchant_id,
      linkRow.amount_paise,
      payerConnection.provider,
      payerConnection.account_ref,
      railRef,
      signAsServer(DOMAIN.gateway, fields),
      idempotencyKey,
      createdAt,
      createdAt,
    )
    run(
      `INSERT INTO gateway_settlements(id, payment_id, merchant_id, amount_paise, provider, account_ref, state, created_at)
       VALUES(?,?,?,?,?,?,'SETTLED',?)`,
      'gset_' + randomUUID(),
      paymentId,
      linkRow.merchant_id,
      linkRow.amount_paise,
      linkRow.settlement_provider,
      'SANDBOX-SETTLEMENT-REF',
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
      settlement_id: one<any>('SELECT id FROM gateway_settlements WHERE payment_id = ?', paymentId)?.id,
    })
    queueEvent('PAYMENT_DEBITED', APP_FOR_PROVIDER[payerConnection.provider], {
      payment_id: paymentId,
      user_id: user.id,
      amount_paise: linkRow.amount_paise,
      rail_ref: railRef,
    })
    appendAudit(user.id, 'gateway_payment_settled', paymentId, {
      link_id: linkRow.id,
      amount_paise: linkRow.amount_paise,
      provider: payerConnection.provider,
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
    notice: 'Sandbox credits only. No real bank debit or settlement occurred.',
  }
}

export function verifyPayment(id: string) {
  const row = one<any>('SELECT * FROM gateway_payments WHERE id = ?', id)
  if (!row) throw new AppError('payment not found', 404, 'NOT_FOUND')
  const ok = verifyAsServer(DOMAIN.gateway, paymentSignedFields(row), row.signature)
  return { ok, id, payment: getPayment(id), fields: paymentSignedFields(row) }
}

export function listPayments(token: string) {
  const user = getUserByToken(token)
  return many<any>(
    `SELECT p.id, p.link_id, p.slug, p.amount_paise, p.platform_fee_paise, p.provider, p.state, p.rail_ref,
      p.created_at, p.payer_id, p.merchant_id, l.product_name
     FROM gateway_payments p JOIN payment_links l ON l.id = p.link_id
     WHERE p.payer_id = ? OR p.merchant_id = ? ORDER BY p.created_at DESC LIMIT 200`,
    user.id,
    user.id,
  )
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
    queueEvent('PAYMENT_REFUNDED', 'SNSX_FIN_SYSTEM', { payment_id: id, reason, amount_paise: row.amount_paise })
    queueEvent('PAYMENT_CREDITED', APP_FOR_PROVIDER[row.provider as Provider], {
      payment_id: id,
      user_id: row.payer_id,
      amount_paise: row.amount_paise,
    })
    appendAudit(user.id, 'gateway_payment_refunded', id, { reason, amount_paise: row.amount_paise })
    return { ...payResult(id), already_refunded: false }
  })
}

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
  const byProvider = many<any>(
    'SELECT provider, COUNT(*) AS payments, COALESCE(SUM(amount_paise),0) AS paise FROM gateway_payments WHERE merchant_id = ? GROUP BY provider',
    user.id,
  )
  return {
    links_created: links,
    payments: row.payments,
    unique_payers: payers,
    gross_paise: row.gross_paise,
    refunded_paise: row.refunded_paise,
    net_settled_paise: settled,
    avg_ticket_paise: Math.round(row.avg_ticket_paise),
    platform_fee_paise: 0,
    by_provider: byProvider,
    sandbox: true,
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
    connections: count("SELECT COUNT(*) AS n FROM user_connections WHERE state = 'ACTIVE'"),
    open_links: count("SELECT COUNT(*) AS n FROM payment_links WHERE state = 'OPEN'"),
    payments: count('SELECT COUNT(*) AS n FROM gateway_payments'),
    settled_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payments WHERE state = 'SETTLED'"),
    refunded_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payments WHERE state = 'REFUNDED'"),
    queued_app_events: count("SELECT COUNT(*) AS n FROM gateway_events WHERE state = 'QUEUED'"),
    sandbox_notice: 'Closed-loop sandbox. No real money, no live bank API, no external app was contacted.',
  }
}

export function gatewayAdmin(table: 'users' | 'connections' | 'links' | 'payments' | 'settlements' | 'events') {
  const queries: Record<typeof table, string> = {
    users: 'SELECT id, phone, name, email, role, state, created_at FROM gateway_users ORDER BY created_at DESC LIMIT 200',
    connections: `SELECT c.id, c.user_id, c.provider, c.state, c.connected_at, e.phone, e.account_ref, e.holder_name,
      u.name AS user_name FROM user_connections c JOIN external_identities e ON e.id = c.external_id
      JOIN gateway_users u ON u.id = c.user_id ORDER BY c.connected_at DESC LIMIT 200`,
    links: 'SELECT id, slug, merchant_id, amount_paise, product_name, settlement_provider, state, created_at, expires_at FROM payment_links ORDER BY created_at DESC LIMIT 200',
    payments: `SELECT p.*, l.product_name FROM gateway_payments p JOIN payment_links l ON l.id = p.link_id
      ORDER BY p.created_at DESC LIMIT 200`,
    settlements: 'SELECT * FROM gateway_settlements ORDER BY created_at DESC LIMIT 200',
    events: 'SELECT * FROM gateway_events ORDER BY created_at DESC LIMIT 200',
  }
  return many<any>(queries[table]).map((row) => {
    const copy: any = { ...row }
    if (typeof copy.phone === 'string') copy.phone = mask(copy.phone)
    if (typeof copy.account_ref === 'string') copy.account_ref_masked = mask(copy.account_ref)
    if (copy.account_ref) delete copy.account_ref
    if (copy.token) delete copy.token
    if (typeof copy.payload_json === 'string') copy.payload = JSON.parse(copy.payload_json)
    return copy
  })
}
