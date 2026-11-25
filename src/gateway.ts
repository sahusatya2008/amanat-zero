import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { canonical, DOMAIN, sha256 } from './crypto.ts'
import { AppError, appendAudit, killSwitchOn, signAsServer, verifyAsServer } from './core.ts'
import { many, one, run, transaction } from './db.ts'

/**
 * SNSX Fin System · Amanat Pay Gateway — closed-loop sandbox.
 *
 * Every identity, wallet, payout and settlement below is local. No network
 * call, no real money, no bank/UPI integration, no claim of approval.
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
      `INSERT OR IGNORE INTO external_identities(id, provider, phone, account_ref, holder_name, state, source, verified)
       VALUES(?,?,?,?,?,'ACTIVE','SEED',1)`,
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
    `SELECT provider, phone, account_ref, holder_name, source, verified
     FROM external_identities WHERE state = 'ACTIVE' AND source = 'SEED' ORDER BY provider, phone`,
  ).map((row) => ({ ...row, provider_label: PROVIDER_LABEL[row.provider as Provider] }))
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
    `SELECT c.id, c.provider, c.external_id, c.connected_at, e.phone, e.account_ref, e.holder_name,
      e.source, e.verified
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
    phone_masked: mask(row.phone),
    account_ref_masked: mask(row.account_ref),
    holder_name: row.holder_name,
    source: row.source || 'SEED',
    verified: row.verified === 1,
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

/**
 * Add a phone to the *local sandbox* identity registry. This is what makes any
 * phone usable in the demo; it does not contact or verify anything externally.
 */
export function provisionIdentity(token: string, input: any) {
  const user = getUserByToken(token)
  const { provider, phone, holder_name, account_ref } = input ?? {}
  if (!isProvider(provider)) throw new AppError('provider must be SNSX_BANK or NADI_PAY')
  if (!phone) throw new AppError('phone is required')
  const normalised = String(phone).replace(/[\s-]/g, '')
  if (!/^\+?[0-9]{8,15}$/.test(normalised)) throw new AppError('phone must be 8–15 digits')
  const existing = one<any>('SELECT * FROM external_identities WHERE provider = ? AND phone = ?', provider, normalised)
  if (existing) {
    return {
      ...existing,
      provider_label: PROVIDER_LABEL[provider],
      phone_masked: mask(existing.phone),
      account_ref_masked: mask(existing.account_ref),
      already_exists: true,
      note: 'This phone is already in the local sandbox registry. You can connect it now.',
    }
  }
  const id = 'ext_' + randomUUID()
  const ref = account_ref || `${provider === 'SNSX_BANK' ? 'SNSX-SB' : 'NADI-PAY'}-${normalised.replace(/\D/g, '').slice(-6)}`
  return transaction(() => {
    run(
      `INSERT INTO external_identities(id, provider, phone, account_ref, holder_name, state, source, created_by, verified)
       VALUES(?,?,?,?,?,'ACTIVE','SELF_DECLARED',?,0)`,
      id,
      provider,
      normalised,
      ref,
      holder_name || user.name,
      user.id,
    )
    queueEvent('IDENTITY_REGISTERED', APP_FOR_PROVIDER[provider], {
      user_id: user.id,
      provider,
      phone: mask(normalised),
      source: 'SELF_DECLARED',
    })
    appendAudit(user.id, 'gateway_identity_provisioned', id, { provider, phone: mask(normalised) })
    const row = one<any>('SELECT * FROM external_identities WHERE id = ?', id)
    return {
      ...row,
      provider_label: PROVIDER_LABEL[provider],
      phone_masked: mask(row.phone),
      account_ref_masked: mask(row.account_ref),
      already_exists: false,
      note: 'Added to the local sandbox registry. This is not bank verification.',
    }
  })
}

export function connectIdentity(token: string, input: any) {
  const user = getUserByToken(token)
  const { provider, phone } = input ?? {}
  if (!isProvider(provider)) throw new AppError('provider must be SNSX_BANK or NADI_PAY')
  if (!phone) throw new AppError('phone is required')
  const normalised = String(phone).replace(/[\s-]/g, '')
  let identity = one<any>(
    "SELECT * FROM external_identities WHERE provider = ? AND phone = ? AND state = 'ACTIVE'",
    provider,
    normalised,
  )
  // The old behaviour failed every phone that was not one of four seeds. In the
  // sandbox, a missing phone is now added to the local registry by default.
  if (!identity) {
    if (input?.auto_provision === false) {
      throw new AppError(
        'phone is not in the local sandbox registry — register it first with /api/gateway/identities/provision',
        404,
        'IDENTITY_NOT_FOUND',
      )
    }
    provisionIdentity(token, { provider, phone: normalised, holder_name: user.name })
    identity = one<any>(
      "SELECT * FROM external_identities WHERE provider = ? AND phone = ? AND state = 'ACTIVE'",
      provider,
      normalised,
    )
  }
  const already = one<any>(
    "SELECT id FROM user_connections WHERE user_id = ? AND external_id = ? AND state = 'ACTIVE'",
    user.id,
    identity!.id,
  )
  if (already) {
    return {
      ...publicConnection(
        internalConnections(user.id).find((c) => c.id === already.id) ?? {
          ...identity,
          id: already.id,
          connected_at: Date.now(),
        },
      ),
      already_connected: true,
      note: 'This identity is already connected.',
    }
  }
  const id = 'conn_' + randomUUID()
  return transaction(() => {
    run(
      `INSERT INTO user_connections(id, user_id, provider, external_id, state, connected_at)
       VALUES(?,?,?,?,'ACTIVE',?)`,
      id,
      user.id,
      provider,
      identity!.id,
      Date.now(),
    )
    queueEvent('IDENTITY_CONNECTED', APP_FOR_PROVIDER[provider], {
      user_id: user.id,
      connection_id: id,
      phone: mask(normalised),
      account_ref: mask(identity!.account_ref),
    })
    appendAudit(user.id, 'gateway_identity_connected', id, { provider, phone: mask(normalised) })
    return {
      id,
      provider,
      provider_label: PROVIDER_LABEL[provider],
      state: 'ACTIVE',
      phone_masked: mask(normalised),
      account_ref_masked: mask(identity!.account_ref),
      source: identity!.source || 'SEED',
      verified: identity!.verified === 1,
      already_connected: false,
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

  const hasSettlement = internalConnections(user.id).some((c) => c.provider === settlement_provider)
  if (!hasSettlement) throw new AppError('connect a matching settlement identity first', 403)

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
    created_at: createdAt,
    expires_at: expiresAt,
  }
  return transaction(() => {
    run(
      `INSERT INTO payment_links(id, slug, merchant_id, amount_paise, product_name, description,
        photo_name, photo_mime, photo_data, settlement_provider, conditions_json, state, signature,
        customer_id, product_id, created_at, expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,'OPEN',?,?,?,?,?)`,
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
    merchant_business: merchant.business_name || merchant.name,
    merchant_kyc: merchant.kyc_state,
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
        provider, account_ref, state, rail_ref, signature, idempotency_key, customer_id, created_at, settled_at)
       VALUES(?,?,?,?,?,?,0,?,?,'SETTLED',?,?,?,?,?,?)`,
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
      linkRow.customer_id,
      createdAt,
      createdAt,
    )
    const settlementId = 'gset_' + randomUUID()
    run(
      `INSERT INTO gateway_settlements(id, payment_id, merchant_id, amount_paise, provider, account_ref, state, created_at)
       VALUES(?,?,?,?,?,?,'SETTLED',?)`,
      settlementId,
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
      settlement_id: settlementId,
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

export function listPayments(token: string, filters: any = {}) {
  const user = getUserByToken(token)
  const where: string[] = ['(p.payer_id = ? OR p.merchant_id = ?)']
  const params: any[] = [user.id, user.id]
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
      p.created_at, p.payer_id, p.merchant_id, p.customer_id, l.product_name
     FROM gateway_payments p JOIN payment_links l ON l.id = p.link_id
     WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC LIMIT ?`,
    ...params,
  )
}

export function exportPaymentsCsv(token: string) {
  const rows = listPayments(token, { limit: 200 })
  const header = 'payment_id,product,amount_paise,platform_fee_paise,provider,state,rail_ref,created_at'
  const body = rows.map((p) =>
    [
      p.id,
      `"${String(p.product_name).replace(/"/g, '""')}"`,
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

/* -------------------------------------------------------------------------- */
/* Payouts                                                                     */
/* -------------------------------------------------------------------------- */

export function requestPayout(token: string, input: any) {
  const user = requireMerchant(token)
  const { amount_paise, connection_id } = input ?? {}
  if (!Number.isInteger(amount_paise) || amount_paise <= 0) throw new AppError('positive amount_paise is required')
  const connection = internalConnections(user.id).find((c) => c.id === connection_id)
  if (!connection) throw new AppError('choose a connected settlement identity', 404, 'CONNECTION_NOT_FOUND')
  const wallet = walletFor(user.id)
  if (wallet.balance_paise < amount_paise) throw new AppError('insufficient sandbox wallet balance', 402, 'INSUFFICIENT_FUNDS')
  const id = 'pout_' + randomUUID()
  const railRef = 'SANDBOX-PAYOUT-' + randomUUID()
  return transaction(() => {
    moveWallet(user.id, -amount_paise, `payout to ${PROVIDER_LABEL[connection.provider as Provider]}`, 'payout', id)
    run(
      `INSERT INTO gateway_payouts(id, merchant_id, connection_id, provider, amount_paise, state, rail_ref, created_at)
       VALUES(?,?,?,?,?,'PROCESSED',?,?)`,
      id,
      user.id,
      connection.id,
      connection.provider,
      amount_paise,
      railRef,
      Date.now(),
    )
    queueEvent('PAYOUT_PROCESSED', APP_FOR_PROVIDER[connection.provider as Provider], {
      payout_id: id,
      merchant_id: user.id,
      amount_paise,
      rail_ref: railRef,
    })
    appendAudit(user.id, 'gateway_payout_processed', id, { amount_paise, provider: connection.provider })
    return getPayout(id)
  })
}

export function getPayout(id: string) {
  const row = one<any>('SELECT * FROM gateway_payouts WHERE id = ?', id)
  if (!row) throw new AppError('payout not found', 404, 'NOT_FOUND')
  return { ...row, provider_label: PROVIDER_LABEL[row.provider as Provider] }
}

export function listPayouts(token: string) {
  const user = getUserByToken(token)
  return many<any>(
    'SELECT * FROM gateway_payouts WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 200',
    user.id,
  ).map((row) => ({ ...row, provider_label: PROVIDER_LABEL[row.provider as Provider] }))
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
  return {
    role: user.role,
    wallet,
    analytics: { ...analytics, success_rate: successRate },
    daily,
    recent_payments: payments.slice(0, 8),
    top_links: topLinks,
    onboarding: {
      account_created: true,
      identity_connected: connections.length > 0,
      first_link: links.length > 0,
      first_payment: payments.length > 0,
      api_key: listApiKeys(token).length > 0,
      webhook: listWebhooks(token).length > 0,
    },
    notice: 'Closed-loop sandbox. No real money, no live bank API, no external app contact.',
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
    identities: count("SELECT COUNT(*) AS n FROM external_identities WHERE state = 'ACTIVE'"),
    self_declared_identities: count("SELECT COUNT(*) AS n FROM external_identities WHERE source = 'SELF_DECLARED'"),
    connections: count("SELECT COUNT(*) AS n FROM user_connections WHERE state = 'ACTIVE'"),
    products: count("SELECT COUNT(*) AS n FROM gateway_products WHERE state = 'ACTIVE'"),
    customers: count('SELECT COUNT(*) AS n FROM gateway_customers'),
    open_links: count("SELECT COUNT(*) AS n FROM payment_links WHERE state = 'OPEN'"),
    payments: count('SELECT COUNT(*) AS n FROM gateway_payments'),
    settled_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payments WHERE state = 'SETTLED'"),
    refunded_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payments WHERE state = 'REFUNDED'"),
    payouts_paise: count("SELECT COALESCE(SUM(amount_paise),0) AS n FROM gateway_payouts WHERE state = 'PROCESSED'"),
    api_keys: count("SELECT COUNT(*) AS n FROM gateway_api_keys WHERE state = 'ACTIVE'"),
    webhooks: count("SELECT COUNT(*) AS n FROM gateway_webhooks WHERE state = 'ACTIVE'"),
    queued_app_events: count("SELECT COUNT(*) AS n FROM gateway_events WHERE state = 'QUEUED'"),
    sandbox_notice: 'Closed-loop sandbox. No real money, no live bank API, no external app was contacted.',
  }
}

export function gatewayAdmin(
  table: 'users' | 'connections' | 'identities' | 'products' | 'customers' | 'links' | 'payments' | 'settlements' | 'payouts' | 'api-keys' | 'webhooks' | 'events',
) {
  const queries: Record<typeof table, string> = {
    users: 'SELECT id, phone, name, email, role, state, business_name, kyc_state, created_at FROM gateway_users ORDER BY created_at DESC LIMIT 200',
    connections: `SELECT c.id, c.user_id, c.provider, c.state, c.connected_at, e.phone, e.account_ref, e.holder_name,
      e.source, u.name AS user_name FROM user_connections c JOIN external_identities e ON e.id = c.external_id
      JOIN gateway_users u ON u.id = c.user_id ORDER BY c.connected_at DESC LIMIT 200`,
    identities: `SELECT id, provider, phone, account_ref, holder_name, state, source, verified, created_by
      FROM external_identities ORDER BY provider, phone LIMIT 300`,
    products: 'SELECT id, merchant_id, name, amount_paise, state, created_at FROM gateway_products ORDER BY created_at DESC LIMIT 200',
    customers: 'SELECT id, merchant_id, name, phone, email, created_at FROM gateway_customers ORDER BY created_at DESC LIMIT 200',
    links: 'SELECT id, slug, merchant_id, amount_paise, product_name, settlement_provider, state, customer_id, created_at, expires_at FROM payment_links ORDER BY created_at DESC LIMIT 200',
    payments: `SELECT p.*, l.product_name FROM gateway_payments p JOIN payment_links l ON l.id = p.link_id
      ORDER BY p.created_at DESC LIMIT 200`,
    settlements: 'SELECT * FROM gateway_settlements ORDER BY created_at DESC LIMIT 200',
    payouts: 'SELECT * FROM gateway_payouts ORDER BY created_at DESC LIMIT 200',
    'api-keys': 'SELECT id, user_id, label, key_id, state, created_at, last_used_at FROM gateway_api_keys ORDER BY created_at DESC LIMIT 200',
    webhooks: 'SELECT id, user_id, url, events_json, state, created_at FROM gateway_webhooks ORDER BY created_at DESC LIMIT 200',
    events: 'SELECT * FROM gateway_events ORDER BY created_at DESC LIMIT 200',
  }
  return many<any>(queries[table]).map((row) => {
    const copy: any = { ...row }
    if (typeof copy.phone === 'string') copy.phone = mask(copy.phone)
    if (typeof copy.account_ref === 'string') copy.account_ref_masked = mask(copy.account_ref)
    if (copy.account_ref) delete copy.account_ref
    if (copy.token) delete copy.token
    if (copy.secret) delete copy.secret
    if (typeof copy.payload_json === 'string') copy.payload = JSON.parse(copy.payload_json)
    if (typeof copy.events_json === 'string') copy.events = JSON.parse(copy.events_json)
    return copy
  })
}
