import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomInt } from 'node:crypto'
import { cancelCheckoutIntent, checkoutIntentsAdmin, createCheckoutIntent, refreshCheckoutIntent } from '../src/checkout.ts'
import {
  acceptPartnerRequest,
  createPaymentLink,
  gatewayAdmin,
  gatewayAdminUser,
  listLinks,
  listPayments,
  partnerMe,
  payLink,
  registerPartnerAccount,
  registerUser,
  requestConnection,
  verifyPayment,
} from '../src/gateway.ts'
import { createServer as createAmanatServer } from '../src/app.ts'
import { many } from '../src/db.ts'

function phone() {
  return '+91' + Array.from({ length: 10 }, () => randomInt(0, 10)).join('')
}

const PAYER_NAME = 'Test Payer'
const PAYER_EMAIL = 'payer@example.com'

function linked(role: 'merchant' | 'customer', provider: 'SNSX_BANK' | 'NADI_PAY' = 'SNSX_BANK') {
  const number = phone()
  const user = registerUser({ phone: number, name: `${role} ${number.slice(-4)}`, role })
  const partner = registerPartnerAccount({ provider, phone: number, holder_name: 'Holder', pin: '1234' })
  const request = requestConnection(user.token, { external_id: partner.account.id })
  const accepted = acceptPartnerRequest(partner.token, request.id)
  return { user, number, partner, connection: accepted.connection! }
}

/** Fake Nadi Admin: Amanat is a client here, never the approver. */
type FakeNadiCall = { path: string; body: any }

async function withFakeNadi<T>(fn: (state: Map<string, string>, calls: FakeNadiCall[]) => Promise<T>): Promise<T> {
  const state = new Map<string, string>()
  const calls: FakeNadiCall[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    const send = (status: number, payload: any) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (req.headers['x-amanat-key'] !== 'checkout-test-key') return send(401, { error: 'bad key' })
    if (req.url === '/api/amanat/integration/spin/verify') {
      calls.push({ path: 'spin', body })
      return send(200, { ok: body.spin === '4321', verifiedAt: Date.now() })
    }
    if (req.url === '/api/amanat/integration/payment-intents' && req.method === 'POST') {
      calls.push({ path: 'create', body })
      state.set(String(body.intentRef), 'PENDING_APPROVAL')
      return send(200, { intentRef: body.intentRef, state: 'PENDING_APPROVAL', approvalRef: 'apr_test' })
    }
    const poll = /^\/api\/amanat\/integration\/payment-intents\/(.+)$/.exec(req.url || '')
    if (poll && req.method === 'GET') {
      calls.push({ path: 'poll', body })
      const ref = decodeURIComponent(poll[1]!)
      const remoteState = state.get(ref) || 'PENDING_APPROVAL'
      return send(200, {
        intentRef: ref,
        state: remoteState,
        ...(remoteState === 'PAID' ? { changeNoteIds: ['NADI100CHANGE'], receiptRef: 'rcpt_notes_test' } : {}),
      })
    }
    if (req.url === '/api/amanat/integration/note-payments') {
      calls.push({ path: 'notes', body })
      return send(200, {
        intentRef: body.intentRef,
        state: 'PAID',
        paidPaise: body.amountPaise,
        changeNoteIds: ['NADI100CHANGE'],
        receiptRef: 'rcpt_notes_test',
        settledAt: Date.now(),
      })
    }
    return send(404, { error: 'not found' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const previousUrl = process.env.NADI_INTEGRATION_URL
  const previousKey = process.env.NADI_INTEGRATION_KEY
  process.env.NADI_INTEGRATION_URL = `http://127.0.0.1:${port}`
  process.env.NADI_INTEGRATION_KEY = 'checkout-test-key'
  try {
    return await fn(state, calls)
  } finally {
    if (previousUrl === undefined) delete process.env.NADI_INTEGRATION_URL
    else process.env.NADI_INTEGRATION_URL = previousUrl
    if (previousKey === undefined) delete process.env.NADI_INTEGRATION_KEY
    else process.env.NADI_INTEGRATION_KEY = previousKey
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

test('a guest without an Amanat account can pay through app approval only', async () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 50_000,
    product_name: 'Guest item',
    settlement_provider: 'SNSX_BANK',
  })
  await withFakeNadi(async (state, calls) => {
    const guestPhone = phone()
    const intent = await createCheckoutIntent({
      slug: link.slug,
      mode: 'SNSX_BANK',
      phone: guestPhone,
      payer_name: PAYER_NAME,
      payer_email: PAYER_EMAIL,
      spin: '4321',
      idempotency_key: 'guest-once-1',
    })
    assert.equal(intent.state, 'PENDING_APPROVAL')
    assert.equal(intent.mode, 'SNSX_BANK')
    assert.ok(intent.pollingToken)
    assert.match(intent.qrPayload || '', /^AMANATPAY1\./)
    assert.equal(checkoutIntentsAdmin().some((row) => row.intentRef === intent.intentRef && !('pollingToken' in row)), true)
    const forwarded = calls.find((call) => call.path === 'create')?.body
    assert.equal(forwarded?.intentRef, intent.intentRef)
    assert.equal(forwarded?.payerEmail, PAYER_EMAIL)
    assert.equal(forwarded?.merchantName, merchant.user.user.business_name)

    // A web caller can only read; the app decision is simulated in the fake.
    state.set(intent.intentRef!, 'PAID')
    const settled = await refreshCheckoutIntent(intent.intentId, intent.pollingToken)
    assert.equal(settled.state, 'SETTLED')
    assert.ok(settled.paymentId)
    assert.equal(settled.payerName, PAYER_NAME)
    assert.equal(settled.payerEmail, PAYER_EMAIL)
    assert.ok(settled.payerTransactionId)
    const verified = verifyPayment(settled.paymentId)
    assert.equal(verified.ok, true)
    assert.equal(verified.payment.payer_name, PAYER_NAME)
    assert.equal(verified.payment.payer_email, PAYER_EMAIL)
    assert.equal(verified.payment.intent_ref, intent.intentRef)
    assert.equal(many<any>('SELECT * FROM gateway_payer_transactions WHERE payment_id = ?', settled.paymentId).length, 1)
    const merchantPayments = listPayments(merchant.user.token, { q: 'Guest item' })
    assert.equal(merchantPayments.some((row: any) => row.id === settled.paymentId && row.payer_name === PAYER_NAME && row.payer_email === PAYER_EMAIL), true)
    const partnerCollection = partnerMe(merchant.partner.token).collections.find((row) => row.payment_id === settled.paymentId)
    assert.equal(partnerCollection?.payer_name, PAYER_NAME)
    assert.equal(partnerCollection?.payer_email, PAYER_EMAIL)
    assert.equal(
      (gatewayAdmin('payer-transactions') as any[]).some(
        (row) => row.payment_id === settled.paymentId && row.payer_email === PAYER_EMAIL && String(row.payer_phone_masked).includes('****'),
      ),
      true,
    )
    assert.ok(cancelCheckoutIntent(intent.intentId, intent.pollingToken).state === 'SETTLED')

    // Replays resume before new-intent validation, so no receipt fields are needed.
    const replay = await createCheckoutIntent({
      slug: link.slug,
      mode: 'SNSX_BANK',
      phone: guestPhone,
      spin: '4321',
      idempotency_key: 'guest-once-1',
    })
    assert.equal(replay.intentId, intent.intentId)
    assert.equal(replay.state, 'SETTLED')
  })
})

test('QR intent is bound to a live payload and can be settled by app notes', async () => {
  const merchant = linked('merchant', 'NADI_PAY')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 40_000, product_name: 'Live QR item', settlement_provider: 'NADI_PAY',
  })
  await withFakeNadi(async (state) => {
    const intent = await createCheckoutIntent({
      slug: link.slug,
      mode: 'QR',
      phone: phone(),
      payer_name: PAYER_NAME,
      payer_email: PAYER_EMAIL,
      idempotency_key: 'qr-live-1',
    })
    assert.equal(intent.state, 'PENDING_APPROVAL')
    assert.match(intent.qrPayload || '', /^AMANATPAY1\./)
    const qrFields = JSON.parse(Buffer.from((intent.qrPayload || '').split('.')[1] || '', 'base64url').toString('utf8'))
    assert.equal(qrFields.intentRef, intent.intentRef)
    assert.equal(qrFields.amountPaise, 40_000)
    assert.equal(qrFields.mode, 'QR')

    // The app settles this exact intent with notes; no web sPIN is involved.
    state.set(intent.intentRef!, 'PAID')
    const settled = await refreshCheckoutIntent(intent.intentId, intent.pollingToken)
    assert.equal(settled.state, 'SETTLED')
    assert.deepEqual(settled.changeNoteIds, ['NADI100CHANGE'])
    const settledEvent = many<{ payload_json: string }>(
      "SELECT payload_json FROM gateway_events WHERE event_type = 'PAYMENT_SETTLED'",
    )
      .map((row) => JSON.parse(row.payload_json))
      .find((payload) => payload.intent_ref === intent.intentRef)
    assert.deepEqual(settledEvent?.change_note_ids, ['NADI100CHANGE'])
  })
})

test('sPIN is required and an incorrect sPIN never creates a funded intent', async () => {
  const merchant = linked('merchant', 'NADI_PAY')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 40_000, product_name: 'PIN item', settlement_provider: 'NADI_PAY',
  })
  await withFakeNadi(async () => {
    await assert.rejects(
      () => createCheckoutIntent({
        slug: link.slug, mode: 'SNSX_BANK', phone: phone(), spin: '9999',
        payer_name: PAYER_NAME, payer_email: PAYER_EMAIL, idempotency_key: 'bad-spin-1',
      }),
      (error: any) => error.code === 'SPIN_INVALID',
    )
    await assert.rejects(
      () => createCheckoutIntent({
        slug: link.slug, mode: 'SNSX_BANK', phone: phone(),
        payer_name: PAYER_NAME, payer_email: PAYER_EMAIL, idempotency_key: 'no-spin-1',
      }),
      (error: any) => error.code === 'SPIN_REQUIRED',
    )
  })
})

test('new checkout intents require a payer name and a valid receipt email', async () => {
  const merchant = linked('merchant', 'SNSX_BANK')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 50_000, product_name: 'Details item', settlement_provider: 'SNSX_BANK',
  })
  const guestPhone = phone()
  const digits = guestPhone.replace(/\D/g, '').slice(-10)
  await withFakeNadi(async () => {
    await assert.rejects(
      () => createCheckoutIntent({
        slug: link.slug, mode: 'SNSX_BANK', phone: guestPhone,
        payer_email: PAYER_EMAIL, spin: '4321', idempotency_key: 'details-no-name',
      }),
      (error: any) => error.code === 'PAYER_NAME_REQUIRED',
    )
    await assert.rejects(
      () => createCheckoutIntent({
        slug: link.slug, mode: 'SNSX_BANK', phone: guestPhone,
        payer_name: PAYER_NAME, spin: '4321', idempotency_key: 'details-no-email',
      }),
      (error: any) => error.code === 'PAYER_EMAIL_INVALID',
    )
    await assert.rejects(
      () => createCheckoutIntent({
        slug: link.slug, mode: 'SNSX_BANK', phone: guestPhone,
        payer_name: PAYER_NAME, payer_email: 'not-an-email', spin: '4321', idempotency_key: 'details-bad-email',
      }),
      (error: any) => error.code === 'PAYER_EMAIL_INVALID',
    )
    assert.equal(many<any>('SELECT id FROM gateway_checkout_intents WHERE payer_phone = ?', digits).length, 0)
  })
})

test('Nadi notes accept overpayment and return change note IDs', async () => {
  const merchant = linked('merchant', 'NADI_PAY')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 40_000, product_name: 'Change item', settlement_provider: 'NADI_PAY',
  })
  await withFakeNadi(async (_state, calls) => {
    const intent = await createCheckoutIntent({
      slug: link.slug,
      mode: 'NADI_PAY',
      phone: phone(),
      payer_name: PAYER_NAME,
      payer_email: PAYER_EMAIL,
      note_ids: ['NADI500NOTE'],
      idempotency_key: 'notes-change-1',
    })
    assert.equal(intent.state, 'SETTLED')
    assert.deepEqual(intent.changeNoteIds, ['NADI100CHANGE'])
    assert.ok(intent.receiptRef)
    const noteCall = calls.find((call) => call.path === 'notes')?.body
    assert.equal(noteCall?.intentRef, intent.intentRef)
    assert.equal(noteCall?.payerName, PAYER_NAME)
    assert.equal(noteCall?.payerEmail, PAYER_EMAIL)
    assert.equal(noteCall?.merchantName, merchant.user.user.business_name)
  })
})

test('the link owner cannot pay, but another merchant can', () => {
  const owner = linked('merchant', 'SNSX_BANK')
  const other = linked('merchant', 'NADI_PAY')
  const link = createPaymentLink(owner.user.token, {
    amount_paise: 20_000, product_name: 'Merchant item', settlement_provider: 'SNSX_BANK',
  })
  assert.throws(
    () => payLink(owner.user.token, { slug: link.slug }),
    (error: any) => error.code === 'SELF_PAYMENT',
  )
  const paid = payLink(other.user.token, { slug: link.slug, idempotency_key: 'merchant-payer-1' })
  assert.equal(paid.payment.state, 'SETTLED')
  assert.equal(paid.payment.payer_id, other.user.id)
  assert.equal(paid.payment.merchant_id, owner.user.id)
})

test('customer list and admin user detail never expose another account', () => {
  const merchant = linked('merchant')
  const customer = linked('customer')
  const other = linked('merchant')
  const link = createPaymentLink(other.user.token, {
    amount_paise: 10_000, product_name: 'Stranger item', settlement_provider: 'SNSX_BANK',
  })
  assert.equal(listLinks(customer.user.token).some((row) => row.id === link.id), false)
  const detail: any = gatewayAdminUser(merchant.user.id)
  assert.equal(detail.user.token, undefined)
  assert.ok(detail.user.phone_masked.includes('****'))
})

test('QR SVG endpoint and signed QR payload are public and link-scoped', async () => {
  const merchant = linked('merchant')
  const link = createPaymentLink(merchant.user.token, {
    amount_paise: 30_000, product_name: 'QR item', settlement_provider: 'SNSX_BANK',
  })
  const server = createAmanatServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const view = await fetch(`${base}/api/gateway/links/${link.slug}`).then((response) => response.json())
    assert.match(view.qr_payload, /^AMANATPAY1\./)
    assert.deepEqual(view.payment_modes, ['SNSX_BANK', 'NADI_PAY', 'QR'])
    const response = await fetch(`${base}/api/gateway/links/${link.slug}/qr.svg`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') || '', /image\/svg\+xml/)
    assert.match(await response.text(), /^<svg/)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})
