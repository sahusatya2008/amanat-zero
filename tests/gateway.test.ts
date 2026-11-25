import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import {
  closeLink,
  connectIdentity,
  createPaymentLink,
  demoIdentities,
  gatewayAdmin,
  gatewayOverview,
  getLinkBySlug,
  ledgerFor,
  loginUser,
  me,
  merchantAnalytics,
  payLink,
  refundPayment,
  registerUser,
  topup,
  verifyLink,
  verifyPayment,
  walletFor,
} from '../src/gateway.ts'
import { setKillSwitch } from '../src/core.ts'

function phone() {
  return '+9' + randomUUID().replace(/-/g, '').slice(0, 10)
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
  const second = connectIdentity(customer.token, { provider: 'SNSX_BANK', phone: demoIdentities().find((d) => d.provider === 'SNSX_BANK')!.phone })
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

test('HTTP surface serves gateway pages, APIs and admin visibility', async () => {
  process.env.AMANAT_PORT = '0'
  process.env.AMANAT_ADMIN_TOKEN = 'gateway-test-admin'
  const { createServer } = await import('../src/app.ts')
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const admin = { 'x-admin-token': 'gateway-test-admin' }

  try {
    for (const page of ['/gateway', '/pay/some-slug', '/admin']) {
      const response = await fetch(base + page)
      assert.equal(response.status, 200, page)
      assert.match(await response.text(), /SNSX|AMANAT/i)
    }
    const identities = await fetch(base + '/api/gateway/demo-identities').then((r) => r.json())
    assert.equal(identities.length >= 4, true)

    const merchant = registerUser({ phone: phone(), name: 'HTTP merchant', role: 'merchant' })
    const customer = registerUser({ phone: phone(), name: 'HTTP customer', role: 'customer' })
    const auth = { 'x-gateway-token': merchant.token }
    const connected = await fetch(base + '/api/gateway/connect', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'SNSX_BANK', phone: identities.find((i: any) => i.provider === 'SNSX_BANK').phone }),
    })
    assert.equal(connected.status, 201)
    const link = await fetch(base + '/api/gateway/links', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ amount_paise: 500, product_name: 'HTTP product', settlement_provider: 'SNSX_BANK' }),
    }).then((r) => r.json())
    assert.equal(link.state, 'OPEN')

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

    for (const path of ['overview', 'users', 'connections', 'links', 'payments', 'settlements', 'events']) {
      const response = await fetch(base + `/api/admin/gateway/${path}`, { headers: admin })
      assert.equal(response.status, 200, path)
      assert.ok(Array.isArray(await response.json()) || path === 'overview')
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})
