import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import {
  availableAccounts,
  disconnectIdentityIntegrated,
  gatewayDashboard,
  listConnectionRequests,
  me,
  registerUser,
  requestConnectionIntegrated,
} from '../src/gateway.ts'
import { syncNadiForToken } from '../src/nadi-sync.ts'
import { createServer } from '../src/app.ts'

type FakeAccount = Record<string, any>
type FakeRequest = Record<string, any>

const KEY = 'amanat-nadi-test-key-0123456789abcdef'

async function fakeNadi(phone: string) {
  const accounts: FakeAccount[] = [
    {
      remoteAccountId: 'bac_test_snsx_1',
      remoteUserId: 'usr_nadi_test_1',
      provider: 'SNSX_BANK',
      providerLabel: 'SNSX Bank',
      accountRef: 'SNSX123456789',
      accountRefMasked: 'SN…6789',
      holderName: 'Real Nadi User',
      phone: `+91${phone}`,
      phoneMasked: '99…0000',
      registeredAt: Date.now() - 60_000,
      status: 'ACTIVE',
      verified: true,
      metadata: { bankName: 'SNSX Bank (Demo)', kycStatus: 'verified', linkedToNadi: true },
    },
    {
      remoteAccountId: 'usr_nadi_test_1',
      remoteUserId: 'usr_nadi_test_1',
      provider: 'NADI_PAY',
      providerLabel: 'Nadi Pay',
      accountRef: 'realuser@nadi',
      accountRefMasked: 're…nadi',
      holderName: 'Real Nadi User',
      phone: `+91${phone}`,
      phoneMasked: '99…0000',
      registeredAt: Date.now() - 120_000,
      status: 'ACTIVE',
      verified: true,
      metadata: { kycStatus: 'verified', deviceBound: true },
    },
    {
      remoteAccountId: 'bac_foreign',
      remoteUserId: 'usr_foreign',
      provider: 'SNSX_BANK',
      providerLabel: 'SNSX Bank',
      accountRef: 'SNSX999999999',
      accountRefMasked: 'SN…9999',
      holderName: 'Foreign User',
      phone: '+919999999999',
      phoneMasked: '99…9999',
      registeredAt: Date.now() - 30_000,
      status: 'ACTIVE',
      verified: true,
      metadata: {},
    },
  ]
  const requests: FakeRequest[] = []
  let seq = 0
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const send = (status: number, body: unknown) => {
      const data = Buffer.from(JSON.stringify(body))
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': data.length })
      res.end(data)
    }
    if (req.headers['x-amanat-key'] !== KEY) return send(401, { error: 'bad key' })
    if (req.method === 'GET' && url.pathname === '/api/amanat/integration/accounts') {
      return send(200, { phoneMasked: '99…0000', accounts })
    }
    if (req.method === 'GET' && url.pathname === '/api/amanat/integration/link-requests') {
      const amanatUserId = url.searchParams.get('amanatUserId')
      return send(200, { requests: requests.filter((row) => row.amanatUserId === amanatUserId) })
    }
    if (req.method === 'POST' && url.pathname === '/api/amanat/integration/link-requests') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const existing = requests.find((row) => row.requestRef === body.requestRef)
      if (existing) return send(201, { request: existing, created: false })
      const account = accounts.find(
        (row) =>
          row.provider === body.provider &&
          (body.provider === 'NADI_PAY' ? row.remoteUserId === body.remoteUserId : row.remoteAccountId === body.remoteAccountId),
      )
      if (!account) return send(400, { error: 'account not found' })
      const row: FakeRequest = {
        id: `alr_fake_${++seq}`,
        requestRef: body.requestRef,
        amanatUserId: body.amanatUserId,
        amanatName: body.amanatName,
        amanatPhoneMasked: '99…0000',
        provider: body.provider,
        providerLabel: body.provider === 'SNSX_BANK' ? 'SNSX Bank' : 'Nadi Pay',
        nadiUserId: body.remoteUserId,
        accountId: body.remoteAccountId || null,
        accountRef: account.accountRef,
        accountRefMasked: account.accountRefMasked,
        holderName: account.holderName,
        status: 'pending',
        note: body.note || null,
        reason: null,
        createdAt: Date.now(),
        decidedAt: null,
        decidedBy: null,
        link: null,
      }
      requests.push(row)
      return send(201, { request: row, created: true })
    }
    const decide = url.pathname.match(/^\/api\/amanat\/integration\/link-requests\/([^/]+)\/(cancel|revoke)$/)
    if (req.method === 'POST' && decide) {
      const row = requests.find((item) => item.id === decide[1])
      if (!row) return send(404, { error: 'not found' })
      if (decide[2] === 'cancel') row.status = 'cancelled'
      else {
        row.status = 'revoked'
        if (row.link) row.link.status = 'revoked'
      }
      return send(200, { request: row })
    }
    return send(404, { error: 'not found' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    accounts,
    requests,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    decide(id: string, status: string, reason: string | null = null) {
      const row = requests.find((item) => item.id === id)
      if (!row) throw new Error('fake request missing')
      row.status = status
      row.reason = reason
      row.decidedAt = Date.now()
      row.decidedBy = 'ANDROID_APP'
      if (status === 'accepted') {
        row.link = { id: 'aml_fake_1', status: 'active', createdAt: Date.now(), revokedAt: null }
      }
    },
  }
}

test('Amanat mirrors real Nadi accounts and app-only approvals', async (t) => {
  const oldUrl = process.env.NADI_INTEGRATION_URL
  const oldKey = process.env.NADI_INTEGRATION_KEY
  const phone = `97${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`
  const fake = await fakeNadi(phone)
  process.env.NADI_INTEGRATION_URL = fake.url
  process.env.NADI_INTEGRATION_KEY = KEY
  t.after(async () => {
    await fake.close()
    if (oldUrl === undefined) delete process.env.NADI_INTEGRATION_URL
    else process.env.NADI_INTEGRATION_URL = oldUrl
    if (oldKey === undefined) delete process.env.NADI_INTEGRATION_KEY
    else process.env.NADI_INTEGRATION_KEY = oldKey
  })

  const merchant = registerUser({
    phone: `+91${phone}`,
    name: 'Amanat Nadi Merchant',
    role: 'merchant',
    business_name: 'Nadi Real Store',
  })

  const sync = await syncNadiForToken(merchant.token)
  assert.equal(sync.ok, true)
  assert.equal(sync.accounts, 2)

  const visible = availableAccounts(merchant.token)
  assert.equal(visible.length, 2)
  assert.ok(visible.every((row) => row.source === 'NADI_ADMIN'))
  assert.ok(visible.every((row) => row.verified === true))
  const snsx = visible.find((row) => row.provider === 'SNSX_BANK')!
  const nadi = visible.find((row) => row.provider === 'NADI_PAY')!
  assert.equal(snsx.account_ref_masked, 'SN********6789')
  assert.equal(nadi.account_ref_masked, 're********nadi')

  const created = await requestConnectionIntegrated(merchant.token, {
    external_id: snsx.id,
    note: 'connect my real SNSX account',
  })
  assert.equal(created.channel, 'NADI_APP')
  assert.equal(created.status, 'PENDING')
  assert.equal(fake.requests.length, 1)
  assert.equal(fake.requests[0].amanatUserId, merchant.user.id)
  assert.equal(fake.requests[0].provider, 'SNSX_BANK')
  assert.equal(availableAccounts(merchant.token).find((row) => row.id === snsx.id)?.state, 'PENDING')

  fake.decide(fake.requests[0].id, 'accepted')
  const acceptedSync = await syncNadiForToken(merchant.token)
  assert.equal(acceptedSync.ok, true)
  const afterAccept = availableAccounts(merchant.token).find((row) => row.id === snsx.id)!
  assert.equal(afterAccept.state, 'CONNECTED')
  assert.ok(afterAccept.connection_id)
  const acceptedRequest = listConnectionRequests(merchant.token).find((row) => row.id === created.id)!
  assert.equal(acceptedRequest.status, 'ACCEPTED')
  assert.equal(acceptedRequest.channel, 'NADI_APP')
  assert.equal(acceptedRequest.decided_by, 'ANDROID_APP')

  const dashboard = gatewayDashboard(merchant.token)
  assert.equal(dashboard.payout_destinations.length, 1)
  assert.equal(dashboard.payout_destinations[0].provider, 'SNSX_BANK')
  assert.equal(dashboard.connection_summary.accepted, 1)

  const meView = me(merchant.token)
  assert.equal(meView.integration.account_source, 'NADI_ADMIN')
  assert.equal(meView.available_accounts.length, 2)

  await disconnectIdentityIntegrated(merchant.token, afterAccept.connection_id!)
  assert.equal(fake.requests[0].status, 'revoked')
  assert.equal(availableAccounts(merchant.token).find((row) => row.id === snsx.id)?.state, 'AVAILABLE')

  const nadiRequest = await requestConnectionIntegrated(merchant.token, { external_id: nadi.id })
  assert.equal(nadiRequest.provider, 'NADI_PAY')
  assert.equal(fake.requests.length, 2)
  fake.decide(fake.requests[1].id, 'rejected', 'not this wallet')
  await syncNadiForToken(merchant.token)
  const rejected = availableAccounts(merchant.token).find((row) => row.id === nadi.id)!
  assert.equal(rejected.state, 'REJECTED')
  assert.equal(rejected.decision_reason, 'not this wallet')
  assert.equal(listConnectionRequests(merchant.token).find((row) => row.id === nadiRequest.id)?.status, 'REJECTED')
})

test('web partner approvals are retired when Nadi integration is enabled', async (t) => {
  const oldUrl = process.env.NADI_INTEGRATION_URL
  const oldKey = process.env.NADI_INTEGRATION_KEY
  process.env.NADI_INTEGRATION_URL = 'http://127.0.0.1:9'
  process.env.NADI_INTEGRATION_KEY = KEY
  t.after(() => {
    if (oldUrl === undefined) delete process.env.NADI_INTEGRATION_URL
    else process.env.NADI_INTEGRATION_URL = oldUrl
    if (oldKey === undefined) delete process.env.NADI_INTEGRATION_KEY
    else process.env.NADI_INTEGRATION_KEY = oldKey
  })

  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const partner = await fetch(`http://127.0.0.1:${port}/partner`)
  assert.equal(partner.status, 410)
  const register = await fetch(`http://127.0.0.1:${port}/api/partner/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'SNSX_BANK', phone: '+919999999999', holder_name: 'Web Partner', pin: '1234' }),
  })
  assert.equal(register.status, 410)
  const health = await fetch(`http://127.0.0.1:${port}/health`).then((response) => response.json())
  assert.match(String((health as any).partner_integration), /Nadi Admin/)

  // The live gateway endpoints still require auth, even with integration on.
  const meResponse = await fetch(`http://127.0.0.1:${port}/api/gateway/available-accounts`)
  assert.equal(meResponse.status, 401)
})
