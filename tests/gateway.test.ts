import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomInt } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import {
  archiveProduct,
  closeLink,
  connectIdentity,
  createApiKey,
  createCustomer,
  createPaymentLink,
  createProduct,
  createWebhook,
  demoIdentities,
  duplicateLink,
  exportPaymentsCsv,
  gatewayAdmin,
  gatewayDashboard,
  gatewayOverview,
  getCustomer,
  getLinkBySlug,
  ledgerFor,
  listApiKeys,
  listConnections,
  listCustomers,
  listPayments,
  listPayouts,
  listProducts,
  listWebhookDeliveries,
  listWebhooks,
  loginUser,
  me,
  merchantAnalytics,
  payLink,
  provisionIdentity,
  refundPayment,
  registerUser,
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

function phone() {
  return '+91' + Array.from({ length: 10 }, () => randomInt(0, 10)).join('')
}

function account(role: 'merchant' | 'customer', provider: 'SNSX_BANK' | 'NADI_PAY') {
  const registered = registerUser({ phone: phone(), name: `${provider} ${role}`, role })
  const identity = demoIdentities().find((d) => d.provider === provider)!
  const connection = connectIdentity(registered.token, { provider, phone: identity.phone })
  assert.equal(connection.state, 'ACTIVE')
  return registered
}

test('register → connect → link → pay → verify → admin outbox', () => {
  const merchant = account('merchant', 'SNSX_BANK')
  const customer = account('customer', 'NADI_PAY')
  const before = gatewayOverview()

  const link = createPaymentLink(merchant.token, {
    amount_paise: 25_000,
    product_name: 'Sandbox consultation',
    description: 'A closed-loop test payment',
    settlement_provider: 'SNSX_BANK',
  })
  assert.equal(link.state, 'OPEN')
  assert.equal(verifyLink(link.id).ok, true)
  assert.equal(getLinkBySlug(link.slug).brand, 'SNSX Fin System · Amanat Pay Gateway')

  const result = payLink(customer.token, { slug: link.slug, idempotency_key: 'once' })
  assert.equal(result.payment.state, 'SETTLED')
  assert.equal(result.payment.platform_fee_paise, 0)
  assert.match(result.payment.rail_ref, /^SANDBOX-GW-/)
  assert.equal(result.settlement?.state, 'SETTLED')
  assert.equal(verifyPayment(result.payment.id).ok, true)

  const replay = payLink(customer.token, { slug: link.slug, idempotency_key: 'once' })
  assert.equal(replay.replayed, true)
  assert.equal(replay.payment.id, result.payment.id)

  assert.equal(walletFor(customer.id).balance_paise, 500_000 - 25_000)
  assert.equal(walletFor(merchant.id).balance_paise, 500_000 + 25_000)
  assert.ok(me(customer.token).connections.length >= 1)
  assert.ok(ledgerFor(customer.token).some((e) => e.reason.includes('Sandbox consultation')))

  const overview = gatewayOverview()
  assert.equal(overview.payments, before.payments + 1)
  assert.ok(overview.queued_app_events > before.queued_app_events)
  assert.ok(gatewayAdmin('events').some((e) => e.event_type === 'PAYMENT_SETTLED'))
  assert.ok(gatewayAdmin('payments').some((p) => p.id === result.payment.id))
  assert.ok(gatewayAdmin('users').every((u) => !('token' in u)))

  const analytics = merchantAnalytics(merchant.token)
  assert.equal(analytics.net_settled_paise >= 25_000, true)
  assert.equal(analytics.platform_fee_paise, 0)
})

test('any phone can be added to the local sandbox identity registry', () => {
  const merchant = registerUser({ phone: phone(), name: 'Registry merchant', role: 'merchant' })

  // Regression for the reported bug: a phone that was never seeded must connect.
  const newPhone = phone()
  const connection = connectIdentity(merchant.token, { provider: 'SNSX_BANK', phone: newPhone })
  assert.equal(connection.state, 'ACTIVE')
  assert.equal(connection.source, 'SELF_DECLARED')
  assert.equal(connection.verified, false)
  assert.match(connection.phone_masked, /\d{4}$/)

  const again = connectIdentity(merchant.token, { provider: 'SNSX_BANK', phone: newPhone })
  assert.equal(again.already_connected, true)

  const otherPhone = phone()
  const provisioned = provisionIdentity(merchant.token, {
    provider: 'NADI_PAY',
    phone: otherPhone,
    holder_name: 'Local holder',
  })
  assert.equal(provisioned.already_exists, false)
  assert.equal(provisioned.source, 'SELF_DECLARED')
  assert.equal(provisioned.phone, otherPhone)
  assert.equal(
    provisionIdentity(merchant.token, { provider: 'NADI_PAY', phone: otherPhone }).already_exists,
    true,
  )

  const unknown = phone()
  assert.throws(
    () => connectIdentity(merchant.token, { provider: 'SNSX_BANK', phone: unknown, auto_provision: false }),
    (error: any) => error.code === 'IDENTITY_NOT_FOUND',
  )

  // Public demo list only exposes the seeded demo identities, not user-entered phones.
  assert.ok(demoIdentities().length >= 4)
  assert.ok(demoIdentities().every((d) => d.source === 'SEED'))
})

test('identity restriction: only matching sandbox identities can pay', () => {
  const merchant = account('merchant', 'SNSX_BANK')
  const customer = account('customer', 'NADI_PAY')
  const link = createPaymentLink(merchant.token, {
    amount_paise: 10_000,
    product_name: 'SNSX-only product',
    settlement_provider: 'SNSX_BANK',
    conditions: [{ type: 'require_snsx_identity' }],
  })
  assert.throws(
    () => payLink(customer.token, { slug: link.slug }),
    (error: any) => error.code === 'IDENTITY_REQUIRED',
  )
  const second = connectIdentity(customer.token, {
    provider: 'SNSX_BANK',
    phone: demoIdentities().find((d) => d.provider === 'SNSX_BANK')!.phone,
  })
  assert.equal(second.provider, 'SNSX_BANK')
  assert.equal(payLink(customer.token, { slug: link.slug }).payment.state, 'SETTLED')
})

test('merchant cannot create a link without a matching settlement identity', () => {
  const merchant = registerUser({ phone: phone(), name: 'Unconnected merchant', role: 'merchant' })
  const connected = account('merchant', 'SNSX_BANK')
  const link = createPaymentLink(connected.token, {
    amount_paise: 100, product_name: 'Someone else link', settlement_provider: 'SNSX_BANK',
  })
  assert.throws(
    () => createPaymentLink(merchant.token, {
      amount_paise: 100, product_name: 'No settlement', settlement_provider: 'SNSX_BANK',
    }),
    (error: any) => error.status === 403,
  )
  assert.throws(
    () => payLink(merchant.token, { slug: link.slug }),
    (error: any) => error.code === 'NO_IDENTITY',
  )
})

test('insufficient balance, single-use, max-payments and closed links are enforced', () => {
  const merchant = account('merchant', 'NADI_PAY')
  const customer = account('customer', 'SNSX_BANK')

  const costly = createPaymentLink(merchant.token, {
    amount_paise: 900_000, product_name: 'Too expensive', settlement_provider: 'NADI_PAY',
  })
  assert.throws(
    () => payLink(customer.token, { slug: costly.slug }),
    (error: any) => error.code === 'INSUFFICIENT_FUNDS',
  )

  const single = createPaymentLink(merchant.token, {
    amount_paise: 100, product_name: 'One only', settlement_provider: 'NADI_PAY',
    conditions: [{ type: 'single_use' }],
  })
  assert.equal(payLink(customer.token, { slug: single.slug }).payment.state, 'SETTLED')
  assert.throws(() => payLink(customer.token, { slug: single.slug }), (error: any) => error.code === 'LINK_CLOSED')

  const limited = createPaymentLink(merchant.token, {
    amount_paise: 100, product_name: 'Limited', settlement_provider: 'NADI_PAY',
    conditions: [{ type: 'max_payments', limit: 0 }],
  })
  assert.throws(() => payLink(customer.token, { slug: limited.slug }), (error: any) => error.code === 'LINK_LIMIT')

  assert.equal(closeLink(merchant.token, limited.id).state, 'CLOSED')
})

test('refund reverses ledger entries and preserves verification', () => {
  const merchant = account('merchant', 'SNSX_BANK')
  const customer = account('customer', 'NADI_PAY')
  const link = createPaymentLink(merchant.token, {
    amount_paise: 40_000, product_name: 'Refundable item', settlement_provider: 'SNSX_BANK',
  })
  const result = payLink(customer.token, { slug: link.slug })
  const payerAfterPay = walletFor(customer.id).balance_paise
  const refund = refundPayment(merchant.token, result.payment.id, 'test refund')
  assert.equal(refund.already_refunded, false)
  assert.equal(refund.payment.state, 'REFUNDED')
  assert.equal(refund.settlement?.state, 'REFUNDED')
  assert.equal(walletFor(customer.id).balance_paise, payerAfterPay + 40_000)
  assert.equal(verifyPayment(result.payment.id).ok, true)
  assert.equal(refundPayment(merchant.token, result.payment.id).already_refunded, true)
  assert.throws(() => refundPayment(customer.token, result.payment.id), (error: any) => error.status === 403)
})

test('photo validation and top-up bounds', () => {
  const merchant = account('merchant', 'NADI_PAY')
  assert.throws(
    () => createPaymentLink(merchant.token, {
      amount_paise: 100, product_name: 'Bad photo', settlement_provider: 'NADI_PAY',
      photo: 'data:text/plain;base64,aGk=',
    }),
    /mime|PNG/i,
  )
  const png = 'data:image/png;base64,' + Buffer.from('tiny').toString('base64')
  const link = createPaymentLink(merchant.token, {
    amount_paise: 100, product_name: 'With photo', settlement_provider: 'NADI_PAY', photo: png,
  })
  assert.ok(link.photo_url?.endsWith('/photo'))
  assert.throws(() => topup(merchant.token, { amount_paise: 0 }), /1000000/)
  assert.equal(topup(merchant.token, { amount_paise: 500 }).balance_paise, 500_500)
})

test('products, customers and links work together', () => {
  const merchant = account('merchant', 'SNSX_BANK')
  const buyer = account('customer', 'NADI_PAY')
  const png = 'data:image/png;base64,' + Buffer.from('tiny-product').toString('base64')

  const product = createProduct(merchant.token, {
    name: 'Starter Kit', amount_paise: 12_300, description: 'Everything to begin', photo: png,
  })
  assert.equal(product.amount_paise, 12_300)
  assert.ok(product.photo_url?.endsWith('/photo'))
  assert.ok(listProducts(merchant.token).some((p) => p.id === product.id))

  const customer = createCustomer(merchant.token, {
    name: 'Aarav Sharma', phone: phone(), email: 'aarav@example.com', notes: 'Repeat buyer',
  })
  assert.ok(listCustomers(merchant.token).some((c) => c.id === customer.id))

  const link = createPaymentLink(merchant.token, {
    product_id: product.id, customer_id: customer.id, settlement_provider: 'SNSX_BANK',
  })
  assert.equal(link.amount_paise, 12_300)
  assert.equal(link.product_name, 'Starter Kit')
  assert.equal(link.description, 'Everything to begin')
  assert.ok(link.photo_url?.endsWith('/photo'))
  assert.equal(link.customer_id, customer.id)

  const paid = payLink(buyer.token, { slug: link.slug })
  assert.equal(paid.payment.customer_id, customer.id)

  const detail = getCustomer(customer.id)
  assert.equal(detail.total_paid_paise, 12_300)
  assert.equal(detail.payments.length, 1)
  assert.equal(detail.payments[0].product_name, 'Starter Kit')

  assert.equal(archiveProduct(merchant.token, product.id).state, 'ARCHIVED')
})

test('sandbox payouts debit the merchant wallet', () => {
  const merchant = account('merchant', 'NADI_PAY')
  const connection = listConnections(merchant.token)[0]

  const payout = requestPayout(merchant.token, { amount_paise: 100_000, connection_id: connection.id })
  assert.equal(payout.state, 'PROCESSED')
  assert.match(payout.rail_ref, /^SANDBOX-PAYOUT-/)
  assert.equal(walletFor(merchant.id).balance_paise, 400_000)
  assert.ok(listPayouts(merchant.token).some((p) => p.id === payout.id))

  assert.throws(
    () => requestPayout(merchant.token, { amount_paise: 900_000, connection_id: connection.id }),
    (error: any) => error.code === 'INSUFFICIENT_FUNDS',
  )
  assert.throws(
    () => requestPayout(merchant.token, { amount_paise: 100, connection_id: 'missing' }),
    (error: any) => error.code === 'CONNECTION_NOT_FOUND',
  )
})

test('test API keys and simulated webhooks are sandbox-safe', () => {
  const merchant = account('merchant', 'SNSX_BANK')

  const key = createApiKey(merchant.token, { label: 'CI key' })
  assert.match(key.secret, /^sk_test_/)
  const listed = listApiKeys(merchant.token)
  assert.ok(listed.some((k) => k.key_id === key.key_id))
  assert.ok(listed.every((k) => !('secret' in k)))
  assert.equal(revokeApiKey(merchant.token, key.id).state, 'REVOKED')

  const hook = createWebhook(merchant.token, {
    url: 'https://example.test/webhook', events: ['payment.settled'],
  })
  assert.match(hook.secret, /^whsec_/)
  assert.deepEqual(listWebhooks(merchant.token)[0].events, ['payment.settled'])

  const delivery = simulateWebhook(merchant.token, hook.id, { event_type: 'payment.settled' })
  const expected = 'sha256=' + createHmac('sha256', hook.secret).update(canonical(delivery.payload)).digest('hex')
  assert.equal(delivery.signature, expected)
  assert.equal(delivery.state, 'SIMULATED')
  assert.ok(listWebhookDeliveries(merchant.token, hook.id).some((d) => d.id === delivery.id))

  assert.throws(() => createWebhook(merchant.token, { url: 'ftp://nope' }), /http/i)
})

test('dashboard, filters, duplication and CSV export', () => {
  const merchant = account('merchant', 'SNSX_BANK')
  const buyer = account('customer', 'NADI_PAY')
  const link = createPaymentLink(merchant.token, {
    amount_paise: 7_500, product_name: 'CSV item', settlement_provider: 'SNSX_BANK',
  })
  const paid = payLink(buyer.token, { slug: link.slug })

  const dashboard = gatewayDashboard(merchant.token)
  assert.equal(dashboard.onboarding.identity_connected, true)
  assert.equal(dashboard.onboarding.first_link, true)
  assert.equal(dashboard.onboarding.first_payment, true)
  assert.equal(dashboard.daily.length, 14)
  assert.ok(dashboard.recent_payments.some((p) => p.id === paid.payment.id))
  assert.equal(merchantAnalytics(merchant.token).platform_fee_paise, 0)

  const filtered = listPayments(merchant.token, { state: 'SETTLED', q: 'CSV item' })
  assert.ok(filtered.some((p) => p.id === paid.payment.id))

  const csv = exportPaymentsCsv(merchant.token)
  assert.match(csv, /^payment_id,product,amount_paise/)
  assert.ok(csv.includes(paid.payment.id))
  assert.ok(csv.includes('CSV item'))

  const duplicate = duplicateLink(merchant.token, link.id)
  assert.notEqual(duplicate.id, link.id)
  assert.equal(duplicate.amount_paise, link.amount_paise)
  assert.equal(duplicate.product_name, link.product_name)
})

test('kill switch blocks gateway payments', () => {
  const merchant = account('merchant', 'SNSX_BANK')
  const customer = account('customer', 'NADI_PAY')
  const link = createPaymentLink(merchant.token, {
    amount_paise: 100, product_name: 'Blocked payment', settlement_provider: 'SNSX_BANK',
  })
  try {
    assert.equal(setKillSwitch(true, 'gateway-test').kill_switch, 'ON')
    assert.throws(() => payLink(customer.token, { slug: link.slug }), (error: any) => error.code === 'RAILS_DISABLED')
  } finally {
    setKillSwitch(false, 'gateway-test')
  }
})

test('HTTP surface serves pages, gateway APIs and admin visibility', async () => {
  process.env.AMANAT_PORT = '0'
  process.env.AMANAT_ADMIN_TOKEN = 'gateway-test-admin'
  const { createServer } = await import('../src/app.ts')
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const admin = { 'x-admin-token': 'gateway-test-admin' }

  try {
    for (const page of ['/', '/gateway', '/pay/some-slug', '/admin']) {
      const response = await fetch(base + page)
      assert.equal(response.status, 200, page)
      assert.match(await response.text(), /SNSX|AMANAT/i)
    }
    const identities = await fetch(base + '/api/gateway/demo-identities').then((r) => r.json())
    assert.equal(identities.length >= 4, true)

    const merchant = registerUser({ phone: phone(), name: 'HTTP merchant', role: 'merchant' })
    const customer = registerUser({ phone: phone(), name: 'HTTP customer', role: 'customer' })
    const auth = { 'x-gateway-token': merchant.token }

    // Explicit provisioning endpoint accepts any phone.
    const freshPhone = phone()
    const provisioned = await fetch(base + '/api/gateway/identities/provision', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'NADI_PAY', phone: freshPhone, holder_name: 'HTTP holder' }),
    })
    assert.equal(provisioned.status, 201)
    const provisionedBody = await provisioned.json()
    assert.equal(provisionedBody.already_exists, false)
    assert.equal(provisionedBody.phone, freshPhone)

    // Auto-provisioning connect works for a never-seeded phone.
    const autoPhone = phone()
    const connected = await fetch(base + '/api/gateway/connect', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'SNSX_BANK', phone: autoPhone }),
    })
    assert.equal(connected.status, 201)
    assert.equal((await connected.json()).source, 'SELF_DECLARED')

    const product = await fetch(base + '/api/gateway/products', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'HTTP product', amount_paise: 500 }),
    }).then((r) => r.json())
    assert.equal(product.name, 'HTTP product')

    const customerRecord = await fetch(base + '/api/gateway/customers', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'HTTP buyer', phone: phone() }),
    }).then((r) => r.json())
    assert.ok(customerRecord.id.startsWith('cus_'))

    const link = await fetch(base + '/api/gateway/links', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        amount_paise: 500,
        product_name: 'HTTP product',
        settlement_provider: 'SNSX_BANK',
        product_id: product.id,
        customer_id: customerRecord.id,
      }),
    }).then((r) => r.json())
    assert.equal(link.state, 'OPEN')
    assert.equal(link.customer_id, customerRecord.id)

    const view = await fetch(base + `/api/gateway/links/${link.slug}`).then((r) => r.json())
    assert.equal(view.product_name, 'HTTP product')
    const unauth = await fetch(base + '/api/gateway/me')
    assert.equal(unauth.status, 401)

    const paid = await fetch(base + '/api/gateway/pay', {
      method: 'POST', headers: { 'x-gateway-token': customer.token, 'content-type': 'application/json' },
      body: JSON.stringify({ slug: link.slug }),
    })
    assert.equal(paid.status, 403) // customer has no connected identity yet
    await fetch(base + '/api/gateway/connect', {
      method: 'POST', headers: { 'x-gateway-token': customer.token, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'NADI_PAY', phone: identities.find((i: any) => i.provider === 'NADI_PAY').phone }),
    })
    const successful = await fetch(base + '/api/gateway/pay', {
      method: 'POST', headers: { 'x-gateway-token': customer.token, 'content-type': 'application/json' },
      body: JSON.stringify({ slug: link.slug, idempotency_key: 'http-test' }),
    }).then((r) => r.json())
    assert.equal(successful.payment.state, 'SETTLED')
    assert.equal(successful.payment.customer_id, customerRecord.id)

    const dashboard = await fetch(base + '/api/gateway/dashboard', { headers: auth }).then((r) => r.json())
    assert.equal(dashboard.role, 'merchant')
    assert.equal(dashboard.onboarding.first_payment, true)

    const csv = await fetch(base + '/api/gateway/payments/export.csv', { headers: auth })
    assert.equal(csv.status, 200)
    assert.match(csv.headers.get('content-type') || '', /text\/csv/)
    assert.match(await csv.text(), /payment_id,product/)

    const apiKey = await fetch(base + '/api/gateway/api-keys', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'HTTP key' }),
    }).then((r) => r.json())
    assert.match(apiKey.secret, /^sk_test_/)

    const hook = await fetch(base + '/api/gateway/webhooks', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.test/hook', events: ['payment.settled'] }),
    }).then((r) => r.json())
    const simulated = await fetch(base + `/api/gateway/webhooks/${hook.id}/simulate`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ event_type: 'payment.settled' }),
    }).then((r) => r.json())
    assert.match(simulated.signature, /^sha256=[0-9a-f]{64}$/)

    const payout = await fetch(base + '/api/gateway/payouts', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ amount_paise: 1_000, connection_id: (await fetch(base + '/api/gateway/connections', { headers: auth }).then((r) => r.json()))[0].id }),
    }).then((r) => r.json())
    assert.equal(payout.state, 'PROCESSED')

    const tables = ['users', 'connections', 'identities', 'products', 'customers', 'links',
      'payments', 'settlements', 'payouts', 'api-keys', 'webhooks', 'events']
    for (const table of tables) {
      const response = await fetch(base + `/api/admin/gateway/${table}`, { headers: admin })
      assert.equal(response.status, 200, table)
      assert.ok(Array.isArray(await response.json()), table)
    }
    const adminOverview = await fetch(base + '/api/admin/gateway/overview', { headers: admin }).then((r) => r.json())
    assert.ok(adminOverview.self_declared_identities >= 2)
    assert.equal(adminOverview.sandbox_notice.includes('No real money'), true)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})

test('login and invalid phone handling', () => {
  const raw = phone()
  const user = registerUser({ phone: raw, name: 'Login user', role: 'customer' })
  assert.throws(() => registerUser({ phone: 'abc', name: 'Bad', role: 'customer' }), /8–15 digits/)
  const signedIn = loginUser({ phone: raw })
  assert.equal(signedIn.user.id, user.id)
  assert.equal(signedIn.token, user.token)
})
