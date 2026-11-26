import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomInt } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import {
  acceptPartnerRequest,
  archiveProduct,
  availableAccounts,
  cancelConnectionRequest,
  closeLink,
  connectIdentity,
  createApiKey,
  createCustomer,
  createPaymentLink,
  createProduct,
  createWebhook,
  disconnectIdentity,
  duplicateLink,
  exportPaymentsCsv,
  gatewayAdmin,
  gatewayAdminAction,
  gatewayAdminBalances,
  gatewayAdminUser,
  gatewayDashboard,
  gatewayOverview,
  getCustomer,
  getLinkBySlug,
  getPartnerAccountByToken,
  getPayment,
  ledgerFor,
  listApiKeys,
  listConnectionRequests,
  listConnections,
  listCustomers,
  listPayments,
  listPayouts,
  listProducts,
  listWebhookDeliveries,
  listWebhooks,
  loginPartnerAccount,
  loginUser,
  logoutPartnerAccount,
  me,
  merchantAnalytics,
  partnerMe,
  payLink,
  provisionIdentity,
  refundPayment,
  registerPartnerAccount,
  registerUser,
  rejectPartnerRequest,
  requestConnection,
  requestPayout,
  revokeApiKey,
  simulateWebhook,
  topup,
  verifyLink,
  verifyPayment,
  walletFor,
} from '../src/gateway.ts'
import { canonical } from '../src/crypto.ts'
import { setKillSwitch } from '../src/core.ts'

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function phone() {
  return '+91' + Array.from({ length: 10 }, () => randomInt(0, 10)).join('')
}

function randomPin() {
  return String(randomInt(1000, 9999))
}

function expectCode(fn: () => any, code: string) {
  assert.throws(fn, (error: any) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`)
    return true
  })
}

function amanat(role: 'merchant' | 'customer' = 'merchant', number = phone(), name = `${role} ${number.slice(-4)}`) {
  return registerUser({ phone: number, name, role, business_name: role === 'merchant' ? `${name} store` : null })
}

function partner(
  number: string,
  provider: 'SNSX_BANK' | 'NADI_PAY' = 'SNSX_BANK',
  holder = 'Partner holder',
  extra: any = {},
) {
  return registerPartnerAccount({
    provider,
    phone: number,
    holder_name: holder,
    pin: randomPin(),
    ...extra,
  })
}

/** One user and one partner account on the same phone, connected through a partner acceptance. */
function linked(role: 'merchant' | 'customer', provider: 'SNSX_BANK' | 'NADI_PAY' = 'SNSX_BANK') {
  const number = phone()
  const user = amanat(role, number, `${role} ${number.slice(-4)}`)
  const partnerAccount = partner(number, provider, `${role} holder`)
  const request = requestConnection(user.token, { external_id: partnerAccount.account.id, note: 'strict match' })
  const accepted = acceptPartnerRequest(partnerAccount.token, request.id)
  assert.equal(accepted.connection?.state, 'ACTIVE')
  return { user, partner: partnerAccount, request, connection: accepted.connection! }
}

/* -------------------------------------------------------------------------- */
/* Strict phone matching                                                       */
/* -------------------------------------------------------------------------- */

test('partner accounts are visible only to the exact same Amanat phone', () => {
  const matchingPhone = phone()
  const partnerAccount = partner(matchingPhone, 'SNSX_BANK', 'Exact match')
  const stranger = amanat('merchant', phone())

  assert.deepEqual(availableAccounts(stranger.token), [])
  assert.deepEqual(me(stranger.token).available_accounts, [])
  expectCode(() => requestConnection(stranger.token, { external_id: partnerAccount.account.id }), 'PHONE_MISMATCH')
  expectCode(() => requestConnection(stranger.token, { external_id: 'ext_missing' }), 'ACCOUNT_NOT_FOUND')
  assert.equal(partnerMe(partnerAccount.token).linked_merchants.length, 0)

  const owner = amanat('merchant', matchingPhone, 'Same phone merchant')
  const visible = availableAccounts(owner.token)
  assert.equal(visible.length, 1)
  assert.equal(visible[0].id, partnerAccount.account.id)
  assert.equal(visible[0].state, 'AVAILABLE')
  assert.equal(visible[0].can_request, true)
  assert.equal(visible[0].provider, 'SNSX_BANK')
  assert.match(visible[0].phone_masked, /\d{4}$/)
  assert.equal(me(owner.token).available_accounts.length, 1)
})

test('phone numbers are normalised before matching, but formatting cannot invent a match', () => {
  const digits = phone()
  const spaced = digits.slice(0, 6) + ' ' + digits.slice(6)
  const partnerAccount = partner(spaced, 'NADI_PAY', 'Spacing check')
  const owner = amanat('customer', digits.replace('+91', '+91 '), 'Spaced user')
  const visible = availableAccounts(owner.token)
  assert.equal(visible.length, 1)
  assert.equal(visible[0].id, partnerAccount.account.id)

  const different = amanat('customer', phone())
  assert.equal(availableAccounts(different.token).length, 0)
})

/* -------------------------------------------------------------------------- */
/* Request lifecycle                                                           */
/* -------------------------------------------------------------------------- */

test('request → partner accept creates the only usable connection', () => {
  const number = phone()
  const merchant = amanat('merchant', number, 'Lifecycle merchant')
  const partnerAccount = partner(number, 'SNSX_BANK', 'Lifecycle partner')

  const request = requestConnection(merchant.token, { external_id: partnerAccount.account.id, note: 'open my store' })
  assert.equal(request.status, 'PENDING')
  assert.match(request.request_ref, /^CR-[0-9A-F]{10}$/)
  assert.equal(request.account_ref_masked, partnerAccount.account.account_ref_masked)
  assert.equal(request.holder_name, 'Lifecycle partner')
  assert.equal(listConnections(merchant.token).length, 0)
  assert.equal(availableAccounts(merchant.token)[0].state, 'PENDING')
  assert.equal(availableAccounts(merchant.token)[0].request_id, request.id)
  expectCode(() => requestConnection(merchant.token, { external_id: partnerAccount.account.id }), 'REQUEST_PENDING')

  const partnerView = partnerMe(partnerAccount.token)
  assert.equal(partnerView.pending_requests.length, 1)
  assert.equal(partnerView.pending_requests[0].id, request.id)
  assert.equal(partnerView.pending_requests[0].business_name, 'Lifecycle merchant store')
  assert.equal(partnerView.pending_requests[0].account_ref_masked, partnerAccount.account.account_ref_masked)
  assert.equal(partnerView.linked_merchants.length, 0)

  const accepted = acceptPartnerRequest(partnerAccount.token, request.id)
  assert.equal(accepted.request.status, 'ACCEPTED')
  assert.equal(accepted.request.decided_by, 'PARTNER_APP')
  assert.equal(accepted.connection?.provider, 'SNSX_BANK')
  assert.equal(accepted.connection?.request_id, request.id)
  assert.ok(accepted.connection?.accepted_at)
  assert.equal(accepted.linked_merchant.user_id, merchant.id)

  const connections = listConnections(merchant.token)
  assert.equal(connections.length, 1)
  assert.equal(connections[0].id, accepted.connection!.id)
  assert.equal(connections[0].source, 'PARTNER')
  assert.equal(connections[0].state, 'ACTIVE')
  assert.equal(availableAccounts(merchant.token)[0].state, 'CONNECTED')
  assert.equal(availableAccounts(merchant.token)[0].connection_id, accepted.connection!.id)
  expectCode(() => requestConnection(merchant.token, { external_id: partnerAccount.account.id }), 'CONNECTION_EXISTS')

  const after = partnerMe(partnerAccount.token)
  assert.equal(after.pending_requests.length, 0)
  assert.equal(after.request_history[0].status, 'ACCEPTED')
  assert.equal(after.linked_merchants.length, 1)
  assert.equal(after.linked_merchants[0].user_id, merchant.id)
  assert.equal(after.linked_merchants[0].wallet_balance_paise, 500_000)
})

test('partner rejection is final for that request, visible in payouts, and never creates a connection', () => {
  const number = phone()
  const merchant = amanat('merchant', number, 'Rejected merchant')
  const partnerAccount = partner(number, 'SNSX_BANK', 'Rejecting partner')
  const request = requestConnection(merchant.token, { external_id: partnerAccount.account.id })

  const rejected = rejectPartnerRequest(partnerAccount.token, request.id, 'phone owner did not approve')
  assert.equal(rejected.status, 'REJECTED')
  assert.equal(rejected.decision_reason, 'phone owner did not approve')
  assert.equal(rejected.decided_by, 'PARTNER_APP')

  const history = listConnectionRequests(merchant.token)
  assert.equal(history.length, 1)
  assert.equal(history[0].status, 'REJECTED')
  assert.equal(listConnections(merchant.token).length, 0)

  const available = availableAccounts(merchant.token)[0]
  assert.equal(available.state, 'REJECTED')
  assert.equal(available.can_request, true)
  assert.equal(available.decision_reason, 'phone owner did not approve')
  expectCode(() => acceptPartnerRequest(partnerAccount.token, request.id), 'REQUEST_NOT_PENDING')
  expectCode(
    () => createPaymentLink(merchant.token, {
      amount_paise: 1_000,
      product_name: 'No approved account',
      settlement_provider: 'SNSX_BANK',
    }),
    'SETTLEMENT_NOT_CONNECTED',
  )

  const dashboard = gatewayDashboard(merchant.token)
  assert.equal(dashboard.connection_summary.accepted, 0)
  assert.equal(dashboard.connection_summary.rejected >= 1, true)
  assert.deepEqual(dashboard.payout_destinations, [])
  assert.equal(dashboard.onboarding.identity_connected, false)
  assert.equal(dashboard.onboarding.identity_requested, true)

  const partnerView = partnerMe(partnerAccount.token)
  assert.equal(partnerView.pending_requests.length, 0)
  assert.equal(partnerView.request_history[0].status, 'REJECTED')
  assert.equal(partnerView.request_history[0].decision_reason, 'phone owner did not approve')
  assert.equal(partnerView.linked_merchants.length, 0)

  // A rejected request can be retried; a fresh partner decision is required.
  const retried = requestConnection(merchant.token, { external_id: partnerAccount.account.id })
  assert.equal(retried.status, 'PENDING')
  assert.equal(availableAccounts(merchant.token)[0].state, 'PENDING')
})

test('merchant can cancel a pending request; partner cannot accept it afterwards', () => {
  const number = phone()
  const merchant = amanat('merchant', number, 'Cancelling merchant')
  const partnerAccount = partner(number, 'NADI_PAY', 'Cancelling partner')
  const request = requestConnection(merchant.token, { external_id: partnerAccount.account.id })

  const cancelled = cancelConnectionRequest(merchant.token, request.id)
  assert.equal(cancelled.status, 'CANCELLED')
  assert.equal(cancelled.decision_reason, 'cancelled by requester')
  assert.equal(partnerMe(partnerAccount.token).pending_requests.length, 0)
  assert.equal(availableAccounts(merchant.token)[0].state, 'AVAILABLE')
  expectCode(() => cancelConnectionRequest(merchant.token, request.id), 'NOT_FOUND')
  expectCode(() => acceptPartnerRequest(partnerAccount.token, request.id), 'REQUEST_NOT_PENDING')
})

/* -------------------------------------------------------------------------- */
/* Payments                                                                    */
/* -------------------------------------------------------------------------- */

test('payment records both accepted connections, settles to the partner account and appears in both ledgers', () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const customer = linked('customer', 'NADI_PAY')
  const before = gatewayOverview()

  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 25_000,
    product_name: 'Partner-approved consultation',
    description: 'A closed-loop test payment',
    settlement_provider: 'SNSX_BANK',
  })
  assert.equal(link.state, 'OPEN')
  assert.equal(link.settlement_provider_label, 'SNSX Bank')
  assert.equal(link.settlement_holder_name, 'merchant holder')
  assert.match(link.settlement_account_ref_masked || '', /[A-Z0-9]{4}$/)
  assert.equal(verifyLink(link.id).ok, true)

  const publicView = getLinkBySlug(link.slug)
  assert.equal(publicView.brand, 'SNSX Fin System · Amanat Pay Gateway')
  assert.equal(publicView.settlement_status, 'ACCEPTED_PARTNER_CONNECTION')
  assert.equal(publicView.sandbox, true)
  assert.equal(publicView.real_money, false)
  assert.match(publicView.fee_policy, /0% Amanat platform fee on UPI/)
  assert.match(publicView.payer_requirement, /exactly match/)

  const result = payLink(customer.user.token, { slug: link.slug, idempotency_key: 'once' })
  assert.equal(result.payment.state, 'SETTLED')
  assert.equal(result.payment.platform_fee_paise, 0)
  assert.match(result.payment.rail_ref, /^SANDBOX-GW-/)
  assert.equal(result.payment.payer_connection_id, customer.connection.id)
  assert.equal(result.payment.merchant_connection_id, merchant.connection.id)
  assert.equal(result.settlement?.state, 'SETTLED')
  assert.equal(result.settlement?.connection_id, merchant.connection.id)
  assert.equal(result.settlement?.external_id, merchant.partner.account.id)
  assert.equal(verifyPayment(result.payment.id).ok, true)
  assert.match(result.notice, /no real bank debit/i)

  const fetched = getPayment(result.payment.id)
  assert.equal(fetched.payer_name, customer.user.user.name)
  assert.match(fetched.settlement_account_ref_masked || '', /[A-Z0-9]{4}$/)

  const replay = payLink(customer.user.token, { slug: link.slug, idempotency_key: 'once' }) as any
  assert.equal(replay.replayed, true)
  assert.equal(replay.payment.id, result.payment.id)

  assert.equal(walletFor(customer.user.id).balance_paise, 500_000 - 25_000)
  assert.equal(walletFor(merchant.user.id).balance_paise, 500_000 + 25_000)
  assert.ok(ledgerFor(customer.user.token).some((entry) => entry.reason.includes('Partner-approved consultation')))

  const merchantPartner = partnerMe(merchant.partner.token)
  assert.equal(merchantPartner.linked_merchants[0].user_id, merchant.user.id)
  assert.equal(merchantPartner.collections.length, 1)
  assert.equal(merchantPartner.collections[0].payment_id, result.payment.id)
  assert.equal(merchantPartner.collections[0].payer_name, customer.user.user.name)
  assert.equal(merchantPartner.collections[0].amount_paise, 25_000)
  assert.equal(merchantPartner.stats.gross_collected_paise >= 25_000, true)
  assert.equal(merchantPartner.stats.pending_with_amanat_paise, 525_000)
  assert.ok(merchantPartner.transactions.some((row) => row.kind === 'COLLECTION' && row.amount_paise === 25_000))
  assert.equal(merchantPartner.stats.account_balance_paise, merchantPartner.stats.payouts_paise)

  const events = gatewayAdmin('events')
  assert.ok(events.some((event) => event.event_type === 'PAYMENT_SETTLED' && event.target_app === 'SNSX_FIN_SYSTEM'))
  assert.ok(events.some((event) => event.event_type === 'COLLECTION_RECEIVED' && event.external_id === merchant.partner.account.id))
  assert.ok(events.some((event) => event.event_type === 'PAYMENT_DEBITED' && event.external_id === customer.partner.account.id))

  const overview = gatewayOverview()
  assert.equal(overview.payments, before.payments + 1)
  assert.ok(overview.queued_app_events > before.queued_app_events)
  assert.ok(gatewayAdmin('payments').some((payment) => payment.id === result.payment.id))
  assert.ok(gatewayAdmin('payments').every((payment) => !('token' in payment)))
})

test('payment is blocked without an accepted payer connection or after settlement is disconnected', () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const unconnected = amanat('customer', phone(), 'No partner link')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 5_000,
    product_name: 'Requires partner acceptance',
    settlement_provider: 'SNSX_BANK',
  })

  expectCode(() => payLink(unconnected.token, { slug: link.slug }), 'NO_IDENTITY')

  const payer = linked('customer', 'NADI_PAY')
  expectCode(
    () => payLink(payer.user.token, { slug: link.slug, connection_id: 'conn_missing' }),
    'CONNECTION_NOT_FOUND',
  )

  disconnectIdentity(merchant.user.token, merchant.connection.id)
  assert.equal(listConnections(merchant.user.token).length, 0)
  expectCode(() => payLink(payer.user.token, { slug: link.slug }), 'SETTLEMENT_CONNECTION_INACTIVE')

  expectCode(
    () => createPaymentLink(merchant.user.token, {
      amount_paise: 100,
      product_name: 'Disconnected settlement',
      settlement_provider: 'SNSX_BANK',
    }),
    'SETTLEMENT_NOT_CONNECTED',
  )
})

test('provider-locked links require an accepted connection of that provider', () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const customer = linked('customer', 'NADI_PAY')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 10_000,
    product_name: 'SNSX-only product',
    settlement_provider: 'SNSX_BANK',
    conditions: [{ type: 'require_snsx_identity' }],
  })
  expectCode(() => payLink(customer.user.token, { slug: link.slug }), 'IDENTITY_REQUIRED')

  const payerNumber = phone()
  const payer = amanat('customer', payerNumber, 'SNSX payer')
  const payerPartner = partner(payerNumber, 'SNSX_BANK', 'SNSX payer partner')
  const request = requestConnection(payer.token, { external_id: payerPartner.account.id })
  const accepted = acceptPartnerRequest(payerPartner.token, request.id)
  const paid = payLink(payer.token, { slug: link.slug, connection_id: accepted.connection!.id })
  assert.equal(paid.payment.state, 'SETTLED')
  assert.equal(paid.payment.payer_connection_id, accepted.connection!.id)
})

test('insufficient balance, single-use, max-payments and closed links are enforced', () => {
  const merchant = linked('merchant', 'NADI_PAY')
  const customer = linked('customer', 'SNSX_BANK')

  const costly = createPaymentLink(merchant.user.token, {
    amount_paise: 900_000, product_name: 'Too expensive', settlement_provider: 'NADI_PAY',
  })
  expectCode(() => payLink(customer.user.token, { slug: costly.slug }), 'INSUFFICIENT_FUNDS')

  const single = createPaymentLink(merchant.user.token, {
    amount_paise: 100, product_name: 'One only', settlement_provider: 'NADI_PAY',
    conditions: [{ type: 'single_use' }],
  })
  assert.equal(payLink(customer.user.token, { slug: single.slug }).payment.state, 'SETTLED')
  expectCode(() => payLink(customer.user.token, { slug: single.slug }), 'LINK_CLOSED')

  const limited = createPaymentLink(merchant.user.token, {
    amount_paise: 100, product_name: 'Limited', settlement_provider: 'NADI_PAY',
    conditions: [{ type: 'max_payments', limit: 0 }],
  })
  expectCode(() => payLink(customer.user.token, { slug: limited.slug }), 'LINK_LIMIT')
  assert.equal(closeLink(merchant.user.token, limited.id).state, 'CLOSED')
})

test('refund reverses ledger entries, updates the partner app and preserves verification', () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const customer = linked('customer', 'NADI_PAY')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 40_000, product_name: 'Refundable item', settlement_provider: 'SNSX_BANK',
  })
  const result = payLink(customer.user.token, { slug: link.slug })
  const payerAfterPay = walletFor(customer.user.id).balance_paise
  const refund = refundPayment(merchant.user.token, result.payment.id, 'test refund')
  assert.equal(refund.already_refunded, false)
  assert.equal(refund.payment.state, 'REFUNDED')
  assert.equal(refund.settlement?.state, 'REFUNDED')
  assert.equal(walletFor(customer.user.id).balance_paise, payerAfterPay + 40_000)
  assert.equal(verifyPayment(result.payment.id).ok, true)
  assert.equal(refundPayment(merchant.user.token, result.payment.id).already_refunded, true)
  assert.throws(() => refundPayment(customer.user.token, result.payment.id), (error: any) => error.status === 403)

  const merchantPartner = partnerMe(merchant.partner.token)
  assert.equal(merchantPartner.stats.refunded_paise, 40_000)
  assert.equal(merchantPartner.stats.net_collected_paise, 0)
  assert.ok(merchantPartner.transactions.some((row) => row.state === 'REFUNDED'))
  assert.ok(gatewayAdmin('events').some((event) => event.event_type === 'COLLECTION_REFUNDED'))
})

/* -------------------------------------------------------------------------- */
/* Payouts                                                                     */
/* -------------------------------------------------------------------------- */

test('payouts go only to an accepted connection and appear in the partner app', () => {
  const merchant = linked('merchant', 'NADI_PAY')
  const connection = listConnections(merchant.user.token)[0]

  const payout = requestPayout(merchant.user.token, { amount_paise: 100_000, connection_id: connection.id })
  assert.equal(payout.state, 'PROCESSED')
  assert.match(payout.rail_ref, /^SANDBOX-PAYOUT-/)
  assert.equal(payout.external_id, merchant.partner.account.id)
  assert.match(payout.account_ref_masked || '', /[A-Z0-9]{4}$/)
  assert.equal(walletFor(merchant.user.id).balance_paise, 400_000)
  assert.ok(listPayouts(merchant.user.token).some((row) => row.id === payout.id))

  const partnerView = partnerMe(merchant.partner.token)
  assert.equal(partnerView.payouts.length, 1)
  assert.equal(partnerView.payouts[0].id, payout.id)
  assert.equal(partnerView.payouts[0].merchant_name, merchant.user.user.business_name)
  assert.equal(partnerView.stats.payouts_paise, 100_000)
  assert.equal(partnerView.stats.account_balance_paise, 100_000)
  assert.ok(partnerView.transactions.some((row) => row.kind === 'PAYOUT' && row.amount_paise === 100_000))
  assert.equal(partnerView.linked_merchants[0].wallet_balance_paise, 400_000)

  expectCode(
    () => requestPayout(merchant.user.token, { amount_paise: 900_000, connection_id: connection.id }),
    'INSUFFICIENT_FUNDS',
  )
  expectCode(
    () => requestPayout(merchant.user.token, { amount_paise: 100, connection_id: 'missing' }),
    'CONNECTION_NOT_FOUND',
  )

  disconnectIdentity(merchant.user.token, connection.id)
  expectCode(
    () => requestPayout(merchant.user.token, { amount_paise: 100, connection_id: connection.id }),
    'CONNECTION_NOT_FOUND',
  )
})

/* -------------------------------------------------------------------------- */
/* Operator console                                                            */
/* -------------------------------------------------------------------------- */

test('admin records, user detail, balances and safe controls cannot forge partner acceptance', () => {
  const number = phone()
  const merchant = amanat('merchant', number, 'Admin merchant')
  const partnerAccount = partner(number, 'SNSX_BANK', 'Admin partner')
  const request = requestConnection(merchant.token, { external_id: partnerAccount.account.id })

  const detail = gatewayAdminUser(merchant.id)
  assert.equal(detail.user.id, merchant.id)
  assert.match(detail.user.phone_masked, /\d{4}$/)
  assert.equal(detail.connection_requests.length, 1)
  assert.equal(detail.connection_requests[0].status, 'PENDING')
  assert.equal(detail.matching_partner_accounts.length, 1)
  assert.equal(detail.matching_partner_accounts[0].account_ref_masked, partnerAccount.account.account_ref_masked)
  assert.equal(detail.connections.length, 0)
  assert.ok(detail.audit.some((row) => row.action === 'gateway_connection_requested'))

  const balances = gatewayAdminBalances()
  assert.ok(balances.some((row) => row.id === merchant.id && row.balance_paise === 500_000))
  assert.ok(balances.every((row) => !('token' in row)))

  const requestRows = gatewayAdmin('connection-requests')
  assert.ok(requestRows.some((row) => row.id === request.id))
  const partnerRows = gatewayAdmin('partner-accounts')
  assert.ok(partnerRows.some((row) => row.id === partnerAccount.account.id))
  assert.ok(partnerRows.every((row) => !('partner_token' in row) && !('pin_hash' in row)))
  assert.ok(gatewayAdmin('users').every((row) => !('token' in row)))

  // Operator can cancel, but there is no action that marks a request accepted.
  expectCode(() => gatewayAdminAction('accept-request', { request_id: request.id }), 'UNKNOWN_ACTION')
  const cancelled = gatewayAdminAction('cancel-request', { request_id: request.id, actor: 'test-operator' }) as any
  assert.equal(cancelled.status, 'CANCELLED')
  const afterCancel = listConnectionRequests(merchant.token)
  assert.equal(afterCancel[0].status, 'CANCELLED')
  assert.equal(afterCancel[0].decided_by, 'OPERATOR')

  const pendingAgain = requestConnection(merchant.token, { external_id: partnerAccount.account.id })
  const suspended = gatewayAdminAction('suspend-user', { user_id: merchant.id, actor: 'test-operator' })
  assert.equal(suspended.state, 'SUSPENDED')
  expectCode(() => me(merchant.token), 'UNAUTHORIZED')
  const suspendedRequests = gatewayAdminUser(merchant.id).connection_requests
  assert.equal(suspendedRequests.find((row) => row.id === pendingAgain.id)?.status, 'CANCELLED')

  assert.equal(gatewayAdminAction('reactivate-user', { user_id: merchant.id, actor: 'test-operator' }).state, 'ACTIVE')
  const accepted = acceptPartnerRequest(
    partnerAccount.token,
    requestConnection(merchant.token, { external_id: partnerAccount.account.id }).id,
  )
  assert.equal(accepted.connection?.state, 'ACTIVE')

  const disconnected = gatewayAdminAction('disconnect-connection', {
    connection_id: accepted.connection!.id,
    actor: 'test-operator',
  })
  assert.equal(disconnected.state, 'DISCONNECTED')
  assert.equal(listConnections(merchant.token).length, 0)

  const archive = gatewayAdminAction('archive-partner-account', {
    external_id: partnerAccount.account.id,
    actor: 'test-operator',
  })
  assert.equal(archive.state, 'ARCHIVED')
  expectCode(() => getPartnerAccountByToken(partnerAccount.token), 'UNAUTHORIZED')
  assert.equal(availableAccounts(merchant.token).length, 0)
  expectCode(() => gatewayAdminAction('drop-database', { actor: 'test-operator' }), 'UNKNOWN_ACTION')
})

test('dashboard surfaces accepted, pending and rejected states with accepted-only payout destinations', () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const secondNumber = phone()
  const secondPartner = partner(secondNumber, 'NADI_PAY', 'Second partner')
  const pendingUser = amanat('merchant', secondNumber, 'Pending merchant')
  const pendingRequest = requestConnection(pendingUser.token, { external_id: secondPartner.account.id })

  const dashboard = gatewayDashboard(merchant.user.token)
  assert.equal(dashboard.role, 'merchant')
  assert.equal(dashboard.connection_summary.accepted, 1)
  assert.equal(dashboard.connections.length, 1)
  assert.equal(dashboard.payout_destinations.length, 1)
  assert.equal(dashboard.payout_destinations[0].connection_id, merchant.connection.id)
  assert.equal(dashboard.payout_destinations[0].state, 'ACCEPTED')
  assert.equal(dashboard.payout_destinations[0].accepted_at, merchant.connection.accepted_at)
  assert.equal(dashboard.onboarding.identity_connected, true)
  assert.equal(dashboard.onboarding.identity_requested, true)
  assert.equal(dashboard.daily.length, 14)

  const pendingDashboard = gatewayDashboard(pendingUser.token)
  assert.equal(pendingDashboard.connection_summary.pending, 1)
  assert.deepEqual(pendingDashboard.payout_destinations, [])
  assert.equal(pendingDashboard.connection_requests[0].id, pendingRequest.id)
})

/* -------------------------------------------------------------------------- */
/* Partner app security                                                        */
/* -------------------------------------------------------------------------- */

test('partner credentials, PIN hashing and session handling are enforced', () => {
  const number = phone()
  const pin = '4821'
  const account = registerPartnerAccount({
    provider: 'SNSX_BANK',
    phone: number,
    holder_name: 'PIN holder',
    pin,
    account_ref: 'SNSX-CUSTOM-4821',
  })
  assert.match(account.token, /^ptok_/)
  assert.equal(account.account.account_ref, 'SNSX-CUSTOM-4821')
  assert.equal(account.account.verified, true)

  expectCode(() => registerPartnerAccount({ provider: 'SNSX_BANK', phone: number, holder_name: 'Dup', pin }), 'PARTNER_ACCOUNT_EXISTS')
  expectCode(() => loginPartnerAccount({ provider: 'SNSX_BANK', phone: number, pin: '0000' }), 'INVALID_PARTNER_CREDENTIALS')
  assert.throws(() => registerPartnerAccount({ provider: 'SNSX_BANK', phone: phone(), holder_name: 'Weak', pin: '12' }), /4–8 digits/)
  assert.throws(() => registerPartnerAccount({ provider: 'OTHER', phone: phone(), holder_name: 'Bad', pin }), /SNSX_BANK/)
  assert.throws(() => registerPartnerAccount({ provider: 'NADI_PAY', phone: phone(), holder_name: 'Bad ref', pin, account_ref: 'x' }), /6–32/)

  const login = loginPartnerAccount({ provider: 'SNSX_BANK', phone: number, pin })
  assert.match(login.token, /^ptok_/)
  assert.equal(login.account.id, account.account.id)
  assert.equal(getPartnerAccountByToken(login.token).id, account.account.id)
  expectCode(() => getPartnerAccountByToken('ptok_nope'), 'UNAUTHORIZED')

  logoutPartnerAccount(login.token)
  expectCode(() => getPartnerAccountByToken(login.token), 'UNAUTHORIZED')
  // Logging in replaces the earlier session token; both are invalid after logout.
  expectCode(() => getPartnerAccountByToken(account.token), 'UNAUTHORIZED')
})

test('partner cannot decide another partner account request', () => {
  const number = phone()
  const merchant = amanat('merchant', number, 'Boundary merchant')
  const owner = partner(number, 'SNSX_BANK', 'Owner partner')
  const otherNumber = phone()
  const other = partner(otherNumber, 'SNSX_BANK', 'Other partner')
  const request = requestConnection(merchant.token, { external_id: owner.account.id })
  expectCode(() => acceptPartnerRequest(other.token, request.id), 'NOT_FOUND')
  expectCode(() => rejectPartnerRequest(other.token, request.id, 'wrong account'), 'NOT_FOUND')
  assert.equal(partnerMe(owner.token).pending_requests.length, 1)
})

/* -------------------------------------------------------------------------- */
/* Existing gateway features under the strict model                            */
/* -------------------------------------------------------------------------- */

test('products, customers, photos and links work together', () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const buyer = linked('customer', 'NADI_PAY')
  const png = 'data:image/png;base64,' + Buffer.from('tiny-product').toString('base64')

  const product = createProduct(merchant.user.token, {
    name: 'Starter Kit', amount_paise: 12_300, description: 'Everything to begin', photo: png,
  })
  assert.equal(product.amount_paise, 12_300)
  assert.ok(product.photo_url?.endsWith('/photo'))
  assert.ok(listProducts(merchant.user.token).some((row) => row.id === product.id))

  const customer = createCustomer(merchant.user.token, {
    name: 'Aarav Sharma', phone: buyer.user.user.phone, email: 'aarav@example.com', notes: 'Repeat buyer',
  })
  assert.ok(listCustomers(merchant.user.token).some((row) => row.id === customer.id))

  const link = createPaymentLink(merchant.user.token, {
    product_id: product.id, customer_id: customer.id, settlement_provider: 'SNSX_BANK',
  })
  assert.equal(link.amount_paise, 12_300)
  assert.equal(link.product_name, 'Starter Kit')
  assert.equal(link.description, 'Everything to begin')
  assert.ok(link.photo_url?.endsWith('/photo'))
  assert.equal(link.customer_id, customer.id)

  const paid = payLink(buyer.user.token, { slug: link.slug })
  assert.equal(paid.payment.customer_id, customer.id)
  const detail = getCustomer(customer.id)
  assert.equal(detail.total_paid_paise, 12_300)
  assert.equal(detail.payments.length, 1)
  assert.equal(detail.payments[0].product_name, 'Starter Kit')
  assert.equal(archiveProduct(merchant.user.token, product.id).state, 'ARCHIVED')
})

test('photo validation and top-up bounds', () => {
  const merchant = linked('merchant', 'NADI_PAY')
  assert.throws(
    () => createPaymentLink(merchant.user.token, {
      amount_paise: 100, product_name: 'Bad photo', settlement_provider: 'NADI_PAY',
      photo: 'data:text/plain;base64,aGk=',
    }),
    /mime|PNG/i,
  )
  const png = 'data:image/png;base64,' + Buffer.from('tiny').toString('base64')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 100, product_name: 'With photo', settlement_provider: 'NADI_PAY', photo: png,
  })
  assert.ok(link.photo_url?.endsWith('/photo'))
  assert.throws(() => topup(merchant.user.token, { amount_paise: 0 }), /1000000/)
  assert.equal(topup(merchant.user.token, { amount_paise: 500 }).balance_paise, 500_500)
})

test('test API keys and simulated webhooks are sandbox-safe', () => {
  const merchant = linked('merchant', 'SNSX_BANK')

  const key = createApiKey(merchant.user.token, { label: 'CI key' })
  assert.match(key.secret, /^sk_test_/)
  const listed = listApiKeys(merchant.user.token)
  assert.ok(listed.some((row) => row.key_id === key.key_id))
  assert.ok(listed.every((row) => !('secret' in row)))
  assert.equal(revokeApiKey(merchant.user.token, key.id).state, 'REVOKED')

  const hook = createWebhook(merchant.user.token, {
    url: 'https://example.test/webhook', events: ['payment.settled'],
  })
  assert.match(hook.secret, /^whsec_/)
  assert.deepEqual(listWebhooks(merchant.user.token)[0].events, ['payment.settled'])

  const delivery = simulateWebhook(merchant.user.token, hook.id, { event_type: 'payment.settled' })
  const expected = 'sha256=' + createHmac('sha256', hook.secret).update(canonical(delivery.payload)).digest('hex')
  assert.equal(delivery.signature, expected)
  assert.equal(delivery.state, 'SIMULATED')
  assert.ok(listWebhookDeliveries(merchant.user.token, hook.id).some((row) => row.id === delivery.id))
  assert.throws(() => createWebhook(merchant.user.token, { url: 'ftp://nope' }), /http/i)
})

test('dashboard filters, duplication and CSV export', () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const buyer = linked('customer', 'NADI_PAY')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 7_500, product_name: 'CSV item', settlement_provider: 'SNSX_BANK',
  })
  const paid = payLink(buyer.user.token, { slug: link.slug })

  const dashboard = gatewayDashboard(merchant.user.token)
  assert.equal(dashboard.onboarding.identity_connected, true)
  assert.equal(dashboard.onboarding.first_link, true)
  assert.equal(dashboard.onboarding.first_payment, true)
  assert.ok(dashboard.recent_payments.some((row) => row.id === paid.payment.id))
  assert.equal(merchantAnalytics(merchant.user.token).platform_fee_paise, 0)

  const filtered = listPayments(merchant.user.token, { state: 'SETTLED', q: 'CSV item' })
  assert.ok(filtered.some((row) => row.id === paid.payment.id))

  const csv = exportPaymentsCsv(merchant.user.token)
  assert.match(csv, /^payment_id,product,payer_name,payer_email,payer_phone_masked,payer_transaction_id,amount_paise/)
  assert.ok(csv.includes(paid.payment.id))
  assert.ok(csv.includes('CSV item'))
  assert.ok(csv.includes(buyer.user.user.business_name))
  assert.match(csv, /\*{4}/)

  const duplicate = duplicateLink(merchant.user.token, link.id)
  assert.notEqual(duplicate.id, link.id)
  assert.equal(duplicate.amount_paise, link.amount_paise)
  assert.equal(duplicate.product_name, link.product_name)
})

test('legacy phone entry is disabled and cannot create identities', () => {
  const user = amanat('merchant')
  expectCode(() => provisionIdentity(user.token, { provider: 'SNSX_BANK', phone: phone() }), 'PHONE_ENTRY_DISABLED')
  expectCode(() => connectIdentity(user.token, { provider: 'SNSX_BANK', phone: phone() }), 'PHONE_ENTRY_DISABLED')
  assert.equal(listConnections(user.token).length, 0)
  assert.throws(() => registerUser({ phone: 'abc', name: 'Bad', role: 'customer' }), /8–15 digits/)
})

test('kill switch blocks gateway payments', () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const customer = linked('customer', 'NADI_PAY')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 100, product_name: 'Blocked payment', settlement_provider: 'SNSX_BANK',
  })
  try {
    assert.equal(setKillSwitch(true, 'gateway-test').kill_switch, 'ON')
    expectCode(() => payLink(customer.user.token, { slug: link.slug }), 'RAILS_DISABLED')
  } finally {
    setKillSwitch(false, 'gateway-test')
  }
})

/* -------------------------------------------------------------------------- */
/* HTTP surface                                                                */
/* -------------------------------------------------------------------------- */

test('HTTP surface serves pages, strict partner flow, checkout and the rebuilt admin console', async () => {
  process.env.AMANAT_PORT = '0'
  process.env.AMANAT_ADMIN_TOKEN = 'gateway-test-admin'
  const { createServer } = await import('../src/app.ts')
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const admin = { 'x-admin-token': 'gateway-test-admin' }
  const post = (path: string, body: any, headers: any = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })

  try {
    for (const page of ['/', '/gateway', '/partner', '/pay/some-slug', '/admin']) {
      const response = await fetch(base + page)
      assert.equal(response.status, 200, page)
      assert.match(await response.text(), /SNSX|Amanat/i, page)
    }
    const payPage = await fetch(base + '/pay/some-slug').then((response) => response.text())
    assert.match(payPage, /id="detailsContinue"/)
    assert.match(payPage, /id="successThanks"/)
    assert.doesNotMatch(payPage, /payerFieldsTitle/)
    const health = await fetch(base + '/health').then((response) => response.json())
    assert.equal(health.real_money, false)
    assert.equal(health.partner_integration, 'local closed-loop bridge')

    // Legacy endpoints are explicitly gone for new writes.
    const merchantNumber = phone()
    const merchant = await post('/api/gateway/register', {
      phone: merchantNumber, name: 'HTTP merchant', role: 'merchant',
    }).then((response) => response.json())
    const auth = { 'x-gateway-token': merchant.token }
    const disabledConnect = await post('/api/gateway/connect', { provider: 'SNSX_BANK', phone: phone() }, auth)
    assert.equal(disabledConnect.status, 410)
    assert.equal((await disabledConnect.json()).error.code, 'PHONE_ENTRY_DISABLED')
    const disabledProvision = await post('/api/gateway/identities/provision', { provider: 'NADI_PAY', phone: phone() }, auth)
    assert.equal(disabledProvision.status, 410)
    assert.equal((await fetch(base + '/api/gateway/demo-identities', { headers: auth })).status, 404)

    // A stranger's partner account is invisible.
    const strangerPartner = await post('/api/partner/register', {
      provider: 'SNSX_BANK', phone: phone(), holder_name: 'Stranger partner', pin: '1234',
    }).then((response) => response.json())
    assert.deepEqual(await fetch(base + '/api/gateway/available-accounts', { headers: auth }).then((response) => response.json()), [])

    // The same phone is required on both sides.
    const partnerAccount = await post('/api/partner/register', {
      provider: 'SNSX_BANK', phone: merchantNumber, holder_name: 'HTTP partner', pin: '4321',
    }).then((response) => response.json())
    assert.match(partnerAccount.token, /^ptok_/)
    const available = await fetch(base + '/api/gateway/available-accounts', { headers: auth }).then((response) => response.json())
    assert.equal(available.length, 1)
    assert.equal(available[0].state, 'AVAILABLE')

    const mismatch = await post(
      '/api/gateway/connection-requests',
      { external_id: strangerPartner.account.id },
      auth,
    )
    assert.equal(mismatch.status, 403)
    assert.equal((await mismatch.json()).error.code, 'PHONE_MISMATCH')

    const created = await post('/api/gateway/connection-requests', { external_id: available[0].id }, auth)
    assert.equal(created.status, 201)
    const request = await created.json()
    assert.equal(request.status, 'PENDING')

    const partnerAuth = { 'x-partner-token': partnerAccount.token }
    const partnerView = await fetch(base + '/api/partner/me', { headers: partnerAuth }).then((response) => response.json())
    assert.equal(partnerView.pending_requests.length, 1)
    assert.equal(partnerView.pending_requests[0].id, request.id)
    assert.equal(partnerView.pending_requests[0].account_ref_masked, partnerAccount.account.account_ref_masked)

    const accepted = await post(`/api/partner/requests/${request.id}/accept`, {}, partnerAuth).then((response) => response.json())
    assert.equal(accepted.connection.state, 'ACTIVE')
    const connectionId = accepted.connection.id

    const dashboard = await fetch(base + '/api/gateway/dashboard', { headers: auth }).then((response) => response.json())
    assert.equal(dashboard.connection_summary.accepted, 1)
    assert.equal(dashboard.payout_destinations[0].connection_id, connectionId)

    const product = await post('/api/gateway/products', { name: 'HTTP product', amount_paise: 500 }, auth).then((response) => response.json())
    const payerNumber = phone()
    const customerRecord = await post('/api/gateway/customers', { name: 'HTTP buyer', phone: payerNumber }, auth).then((response) => response.json())
    assert.ok(customerRecord.id.startsWith('cus_'))
    const linkResponse = await post('/api/gateway/links', {
      amount_paise: 500,
      product_name: 'HTTP product',
      settlement_provider: 'SNSX_BANK',
      product_id: product.id,
      customer_id: customerRecord.id,
    }, auth)
    assert.equal(linkResponse.status, 201)
    const link = await linkResponse.json()
    assert.equal(link.state, 'OPEN')
    assert.equal(link.customer_id, customerRecord.id)
    assert.match(link.settlement_account_ref_masked, /[A-Z0-9]{4}$/)

    const view = await fetch(base + `/api/gateway/links/${link.slug}`).then((response) => response.json())
    assert.equal(view.settlement_status, 'ACCEPTED_PARTNER_CONNECTION')
    assert.equal((await fetch(base + '/api/gateway/me')).status, 401)

    // The payer needs their own accepted same-phone partner connection.
    const payer = await post('/api/gateway/register', { phone: payerNumber, name: 'HTTP payer', role: 'customer' }).then((response) => response.json())
    const payerPartner = await post('/api/partner/register', {
      provider: 'NADI_PAY', phone: payerNumber, holder_name: 'HTTP payer partner', pin: '2468',
    }).then((response) => response.json())
    const payerAvailable = await fetch(base + '/api/gateway/available-accounts', {
      headers: { 'x-gateway-token': payer.token },
    }).then((response) => response.json())
    const payerRequest = await post('/api/gateway/connection-requests', { external_id: payerAvailable[0].id }, {
      'x-gateway-token': payer.token,
    }).then((response) => response.json())
    const payerAccepted = await post(`/api/partner/requests/${payerRequest.id}/accept`, {}, {
      'x-partner-token': payerPartner.token,
    }).then((response) => response.json())

    const blocked = await post('/api/gateway/pay', { slug: link.slug }, { 'x-gateway-token': payer.token })
    assert.equal(blocked.status, 200)
    assert.equal((await blocked.json()).payment.state, 'SETTLED')

    const paidLink = await post('/api/gateway/links', {
      amount_paise: 250,
      product_name: 'HTTP second item',
      settlement_provider: 'SNSX_BANK',
    }, auth).then((response) => response.json())
    const paid = await post('/api/gateway/pay', {
      slug: paidLink.slug,
      connection_id: payerAccepted.connection.id,
      idempotency_key: 'http-test',
    }, { 'x-gateway-token': payer.token }).then((response) => response.json())
    assert.equal(paid.payment.state, 'SETTLED')
    assert.equal(paid.payment.payer_connection_id, payerAccepted.connection.id)
    assert.equal(paid.payment.merchant_connection_id, connectionId)

    const partnerAfterPay = await fetch(base + '/api/partner/me', { headers: partnerAuth }).then((response) => response.json())
    assert.equal(partnerAfterPay.collections.length, 2)
    assert.equal(partnerAfterPay.stats.gross_collected_paise, 750)

    const csv = await fetch(base + '/api/gateway/payments/export.csv', { headers: auth })
    assert.equal(csv.status, 200)
    assert.match(csv.headers.get('content-type') || '', /text\/csv/)
    assert.match(await csv.text(), /payment_id,product/)

    const payout = await post('/api/gateway/payouts', { amount_paise: 100, connection_id: connectionId }, auth)
      .then((response) => response.json())
    assert.equal(payout.state, 'PROCESSED')
    assert.equal(payout.external_id, partnerAccount.account.id)

    const tables = [
      'users', 'connections', 'connection-requests', 'identities', 'partner-accounts',
      'products', 'customers', 'links', 'payments', 'settlements', 'payouts', 'api-keys', 'webhooks', 'events',
    ]
    for (const table of tables) {
      const response = await fetch(base + `/api/admin/gateway/${table}`, { headers: admin })
      assert.equal(response.status, 200, table)
      assert.ok(Array.isArray(await response.json()), table)
    }
    const adminDetail = await fetch(base + `/api/admin/gateway/users/${merchant.id}`, { headers: admin })
      .then((response) => response.json())
    assert.equal(adminDetail.connections.length, 1)
    assert.equal(adminDetail.matching_partner_accounts.length, 1)
    assert.ok(adminDetail.payments.length >= 2)
    assert.ok(adminDetail.audit.length > 0)
    const adminBalances = await fetch(base + '/api/admin/gateway/balances', { headers: admin }).then((response) => response.json())
    assert.ok(adminBalances.some((row) => row.id === merchant.id))
    const activity = await fetch(base + '/api/admin/gateway/activity?limit=10', { headers: admin }).then((response) => response.json())
    assert.equal(activity.length, 10)
    assert.ok(activity.every((row) => !('token' in row)))

    const adminOverview = await fetch(base + '/api/admin/gateway/overview', { headers: admin }).then((response) => response.json())
    assert.ok(adminOverview.partner_accounts >= 2)
    assert.ok(adminOverview.accepted_requests >= 2)
    assert.equal(typeof adminOverview.legacy_identities, 'number')
    assert.match(adminOverview.sandbox_notice, /phone-matched/)

    // Operator cannot forge acceptance, but can cancel and disconnect.
    const forge = await post(`/api/admin/gateway/actions/accept-request`, { request_id: request.id, actor: 'http-test' }, admin)
    assert.equal(forge.status, 400)
    assert.equal((await forge.json()).error.code, 'UNKNOWN_ACTION')
    const disconnect = await post('/api/admin/gateway/actions/disconnect-connection', {
      connection_id: connectionId, actor: 'http-test',
    }, admin)
    assert.equal(disconnect.status, 200)
    assert.equal((await disconnect.json()).state, 'DISCONNECTED')
    const partnerViewAfter = await fetch(base + '/api/partner/me', { headers: partnerAuth }).then((response) => response.json())
    assert.equal(partnerViewAfter.linked_merchants.length, 0)

    assert.equal((await fetch(base + '/api/admin/gateway/overview')).status, 401)
    assert.equal((await fetch(base + '/api/partner/me')).status, 401)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})

test('login returns the same account and rejects malformed phones', () => {
  const raw = phone()
  const user = registerUser({ phone: raw, name: 'Login user', role: 'customer' })
  assert.throws(() => registerUser({ phone: 'abc', name: 'Bad', role: 'customer' }), /8–15 digits/)
  const signedIn = loginUser({ phone: raw })
  assert.equal(signedIn.user.id, user.id)
  assert.equal(signedIn.token, user.token)
})
