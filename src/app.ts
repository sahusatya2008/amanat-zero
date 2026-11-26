import http from 'node:http'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as core from './core.ts'
import { one } from './db.ts'
import { runDemo } from './demo.ts'
import { createDisclosure, listDisclosures, verifyDisclosure } from './disclosure.ts'
import {
  decideDispute,
  getDispute,
  getReconciliation,
  listDisputes,
  listReconciliations,
  openDispute,
  runReconciliation,
  verifyReconciliation,
} from './assurance.ts'
import {
  closeRightsRequest,
  createPrivacyNotice,
  getPrivacyConsent,
  listPrivacyNotices,
  listRightsRequests,
  openRightsRequest,
  privacyOverview,
  recordPrivacyConsent,
  withdrawPrivacyConsent,
} from './privacy.ts'
import {
  acceptPartnerRequest,
  archiveProduct,
  availableAccounts,
  cancelConnectionRequest,
  cancelConnectionRequestIntegrated,
  closeLink,
  connectIdentity,
  createApiKey,
  createCustomer,
  createPaymentLink as createLink,
  createProduct,
  createWebhook,
  disconnectIdentity,
  disconnectIdentityIntegrated,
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
  getLinkPhoto,
  getProduct,
  getProductPhoto,
  ledgerFor,
  listApiKeys,
  listConnectionRequests,
  listConnections,
  listCustomers,
  listLinks,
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
  requestConnectionIntegrated,
  requestPayout,
  revokeApiKey,
  simulateWebhook,
  topup,
  verifyLink,
  verifyPayment,
  webhookEvents,
} from './gateway.ts'
import { syncNadiForToken } from './nadi-sync.ts'
import { isNadiIntegrationEnabled } from './nadi.ts'
import { cancelCheckoutIntent, checkoutIntentsAdmin, checkoutQrPayload, createCheckoutIntent, refreshCheckoutIntent } from './checkout.ts'
import { renderQrSvg } from './qr.ts'

const PORT = Number(process.env.AMANAT_PORT || 8811)
const HOST = process.env.AMANAT_HOST || '127.0.0.1'
const ADMIN_TOKEN = process.env.AMANAT_ADMIN_TOKEN || 'sandbox-admin'
const MAX_BODY = 1024 * 1024

// Hardened response headers on every surface. Checkout pages deliberately use
// inline scripts, so a strict CSP would break the sandboxed UI; the rest of
// the browser-facing controls stay conservative.
const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
}

function json(res: http.ServerResponse, status: number, body: any) {
  const payload = JSON.stringify(body, null, 2)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...SECURITY_HEADERS,
  })
  res.end(payload)
}

function text(res: http.ServerResponse, status: number, body: string | Buffer, contentType: string, filename?: string) {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...SECURITY_HEADERS,
    ...(filename ? { 'content-disposition': `attachment; filename="${filename}"` } : {}),
  })
  res.end(body)
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new core.AppError('request body too large', 413)
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new core.AppError('invalid JSON body')
  }
}

function requireAdmin(req: http.IncomingMessage, url: URL) {
  const supplied = req.headers['x-admin-token'] ?? url.searchParams.get('token')
  if (supplied !== ADMIN_TOKEN) {
    throw new core.AppError('admin token required', 401, 'UNAUTHORIZED')
  }
}

function gatewayToken(req: http.IncomingMessage, url: URL) {
  const token = req.headers['x-gateway-token'] ?? url.searchParams.get('gateway_token')
  if (!token || typeof token !== 'string') {
    throw new core.AppError('gateway token required — register or login first', 401, 'UNAUTHORIZED')
  }
  return token
}

function partnerToken(req: http.IncomingMessage, url: URL) {
  const token = req.headers['x-partner-token'] ?? url.searchParams.get('partner_token')
  if (!token || typeof token !== 'string') {
    throw new core.AppError('partner app token required — register or login in the partner app', 401, 'UNAUTHORIZED')
  }
  return token
}

/**
 * Pull real account/request state from Nadi Admin before answering identity
 * routes. When integration is on, a failed Nadi sync must not silently leave a
 * stale account list or a stale acceptance in place.
 */
async function prepareNadi(token: string, required: boolean) {
  const result = await syncNadiForToken(token)
  if (!result.ok && !result.skipped && required) {
    throw new core.AppError(
      result.error || 'Nadi Admin registry is unavailable',
      503,
      'NADI_INTEGRATION_UNAVAILABLE',
    )
  }
  return result
}

function match(pathname: string, pattern: RegExp): string[] | null {
  const result = pattern.exec(pathname)
  return result ? result.slice(1) : null
}

export function createServer() {
  const consoleHtml = readFileSync(path.join(process.cwd(), 'public', 'admin.html'))
  const gatewayHtml = readFileSync(path.join(process.cwd(), 'public', 'gateway.html'))
  const payHtml = readFileSync(path.join(process.cwd(), 'public', 'pay.html'))
  const partnerHtml = readFileSync(path.join(process.cwd(), 'public', 'partner.html'))
  const landingHtml = readFileSync(path.join(process.cwd(), 'public', 'landing.html'))
  const nadiIntegrationOn = isNadiIntegrationEnabled()
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${HOST}`)
      const p = url.pathname
      const method = req.method || 'GET'
      let params: string[] | null

      if (method === 'GET' && p === '/') {
        return text(res, 200, landingHtml.toString('utf8'), 'text/html; charset=utf-8')
      }
      if (method === 'GET' && p === '/admin') {
        return text(res, 200, consoleHtml.toString('utf8'), 'text/html; charset=utf-8')
      }
      if (method === 'GET' && p === '/gateway') {
        return text(res, 200, gatewayHtml.toString('utf8'), 'text/html; charset=utf-8')
      }
      if (method === 'GET' && p === '/partner') {
        if (nadiIntegrationOn) {
          return text(
            res,
            410,
            'Web partner approvals are retired while Nadi Admin integration is enabled. Accept or reject Amanat requests inside the SNSX Bank or Nadi Pay Android app.',
            'text/plain; charset=utf-8',
          )
        }
        return text(res, 200, partnerHtml.toString('utf8'), 'text/html; charset=utf-8')
      }
      if (method === 'GET' && (params = match(p, /^\/pay\/([^/]+)$/))) {
        return text(res, 200, payHtml.toString('utf8'), 'text/html; charset=utf-8')
      }
      if (method === 'GET' && p === '/health') {
        return json(res, 200, {
          status: 'ok',
          project: 'SNSX Fin System · Amanat Pay Gateway',
          sandbox: true,
          real_money: false,
          partner_integration: nadiIntegrationOn
            ? 'Nadi Admin records + SNSX Bank / Nadi app approvals'
            : 'local closed-loop bridge',
          chains: core.verifyChains().ok,
        })
      }
      if (method === 'GET' && p === '/api/meta') {
        return json(res, 200, {
          name: 'SNSX Fin System · Amanat Pay Gateway',
          tagline: 'Payments with rules, not just a tap.',
          phase: 'sandbox',
          real_money: false,
          identity_model: nadiIntegrationOn
            ? 'Nadi Admin account registry + same-phone match + SNSX Bank / Nadi app approval'
            : 'same-phone partner account + local bridge approval',
          integration: {
            enabled: nadiIntegrationOn,
            source: nadiIntegrationOn ? 'NADI_ADMIN' : 'LOCAL_PARTNER_BRIDGE',
            approvals: nadiIntegrationOn ? 'SNSX_BANK_APP_OR_NADI_APP' : 'LOCAL_PARTNER_BRIDGE',
          },
          fee_policy: '0% Amanat platform fee on UPI; partner/rail MDR shown separately when live',
          rails: core.rails(),
          admin_token_env: 'AMANAT_ADMIN_TOKEN',
        })
      }
      if (method === 'GET' && p === '/api/rails') return json(res, 200, core.rails())
      if (method === 'POST' && p === '/api/demo/run') return json(res, 200, runDemo())

      const body = method === 'POST' ? await readJson(req) : {}

      /* ---------------- SNSX Fin System · Amanat Pay Gateway ---------------- */
      // Public: anyone may inspect a hosted payment link before signing in.
      if (method === 'GET' && (params = match(p, /^\/api\/gateway\/links\/([^/]+)\/photo$/))) {
        const photo = getLinkPhoto(params[0])
        return text(res, 200, photo.data, photo.mime)
      }
      if (method === 'GET' && (params = match(p, /^\/api\/gateway\/products\/([^/]+)\/photo$/))) {
        const photo = getProductPhoto(params[0])
        return text(res, 200, photo.data, photo.mime)
      }
      if (method === 'GET' && p === '/api/gateway/webhook-events') return json(res, 200, webhookEvents())
      if (method === 'GET' && (params = match(p, /^\/api\/gateway\/links\/([^/]+)\/qr\.svg$/))) {
        const intentId = url.searchParams.get('intent')
        const token = url.searchParams.get('token')
        // With an intent + polling token we render the live, intent-bound QR;
        // otherwise this remains the public static link QR.
        const payload = intentId && token
          ? checkoutQrPayload(intentId, token)
          : String(getLinkBySlug(params[0]).qr_payload || '')
        if (!payload) throw new core.AppError('QR payload unavailable for this link', 409, 'QR_UNAVAILABLE')
        return text(res, 200, renderQrSvg(params[0] + (intentId ? ':' + intentId : ''), payload), 'image/svg+xml')
      }
      if (method === 'GET' && (params = match(p, /^\/api\/gateway\/links\/([^/]+)$/))) {
        return json(res, 200, getLinkBySlug(params[0]))
      }
      // Receipts and signed links are publicly verifiable — that is the point.
      if (method === 'GET' && (params = match(p, /^\/api\/gateway\/payments\/([^/]+)\/verify$/))) {
        return json(res, 200, verifyPayment(params[0]))
      }
      if (method === 'GET' && (params = match(p, /^\/api\/gateway\/links\/([^/]+)\/verify$/))) {
        return json(res, 200, verifyLink(params[0]))
      }
      // Hosted checkout intents are public by design: a payer may be a merchant,
      // a customer, or not registered at Amanat at all. The polling token is a
      // capability returned only to the creator; it never grants dashboard
      // access and no caller can accept a payment from this surface.
      if (method === 'POST' && p === '/api/gateway/checkout/intents') {
        return json(res, 201, await createCheckoutIntent(body))
      }
      if (method === 'GET' && (params = match(p, /^\/api\/gateway\/checkout\/intents\/([^/]+)$/))) {
        const token = url.searchParams.get('token') || ''
        return json(res, 200, await refreshCheckoutIntent(params[0], token))
      }
      if (
        method === 'POST' &&
        (params = match(p, /^\/api\/gateway\/checkout\/intents\/([^/]+)\/cancel$/))
      ) {
        return json(res, 200, cancelCheckoutIntent(params[0], String(body.token || '')))
      }

      if (method === 'POST' && p === '/api/gateway/register') return json(res, 201, registerUser(body))
      if (method === 'POST' && p === '/api/gateway/login') return json(res, 200, loginUser(body))

      /* ---------------- Partner bridge (fallback only) ---------------- */
      if (p.startsWith('/api/partner/')) {
        if (nadiIntegrationOn) {
          return json(res, 410, {
            error:
              'web partner approvals are retired while Nadi Admin integration is enabled — use the SNSX Bank or Nadi Pay Android app',
            code: 'PARTNER_WEB_RETIRED',
          })
        }
        if (method === 'POST' && p === '/api/partner/register') return json(res, 201, registerPartnerAccount(body))
        if (method === 'POST' && p === '/api/partner/login') return json(res, 200, loginPartnerAccount(body))
        const token = partnerToken(req, url)
        if (method === 'GET' && p === '/api/partner/me') return json(res, 200, partnerMe(token))
        if (method === 'POST' && p === '/api/partner/logout') return json(res, 200, logoutPartnerAccount(token))
        if (method === 'POST' && (params = match(p, /^\/api\/partner\/requests\/([^/]+)\/accept$/))) {
          return json(res, 200, acceptPartnerRequest(token, params[0]))
        }
        if (method === 'POST' && (params = match(p, /^\/api\/partner\/requests\/([^/]+)\/reject$/))) {
          return json(res, 200, rejectPartnerRequest(token, params[0], body.reason || 'rejected in partner app'))
        }
      }

      if (p.startsWith('/api/gateway/')) {
        const token = gatewayToken(req, url)
        if (method === 'GET' && p === '/api/gateway/me') {
          const sync = await prepareNadi(token, false)
          const payload: any = me(token)
          payload.integration = {
            ...payload.integration,
            sync: sync.skipped ? 'DISABLED' : sync.ok ? 'SYNCED' : 'UNAVAILABLE',
            sync_error: sync.ok || sync.skipped ? null : sync.error || 'Nadi Admin unavailable',
          }
          return json(res, 200, payload)
        }
        if (method === 'GET' && p === '/api/gateway/dashboard') {
          await prepareNadi(token, true)
          return json(res, 200, gatewayDashboard(token))
        }

        // Strict, Nadi-Admin-backed account discovery and app approvals.
        if (method === 'GET' && p === '/api/gateway/available-accounts') {
          await prepareNadi(token, true)
          return json(res, 200, availableAccounts(token))
        }
        if (method === 'GET' && p === '/api/gateway/connection-requests') {
          await prepareNadi(token, true)
          return json(res, 200, listConnectionRequests(token))
        }
        if (method === 'POST' && p === '/api/gateway/connection-requests') {
          return json(res, 201, await requestConnectionIntegrated(token, body))
        }
        if (method === 'POST' && (params = match(p, /^\/api\/gateway\/connection-requests\/([^/]+)\/cancel$/))) {
          return json(res, 200, await cancelConnectionRequestIntegrated(token, params[0]))
        }
        if (method === 'GET' && p === '/api/gateway/connections') {
          await prepareNadi(token, false)
          return json(res, 200, listConnections(token))
        }
        if (method === 'POST' && (params = match(p, /^\/api\/gateway\/connections\/([^/]+)\/disconnect$/))) {
          return json(res, 200, await disconnectIdentityIntegrated(token, params[0]))
        }
        // Explicitly disabled legacy entry points: no typing a phone, no demo accounts.
        if (method === 'POST' && p === '/api/gateway/identities/provision') {
          return json(res, 410, provisionIdentity(token, body))
        }
        if (method === 'POST' && p === '/api/gateway/connect') return json(res, 410, connectIdentity(token, body))

        // Wallet
        if (method === 'POST' && p === '/api/gateway/topup') return json(res, 200, topup(token, body))
        if (method === 'GET' && p === '/api/gateway/ledger') return json(res, 200, ledgerFor(token))

        // Products and customers
        if (method === 'POST' && p === '/api/gateway/products') return json(res, 201, createProduct(token, body))
        if (method === 'GET' && p === '/api/gateway/products') return json(res, 200, listProducts(token))
        if (method === 'POST' && (params = match(p, /^\/api\/gateway\/products\/([^/]+)\/archive$/))) {
          return json(res, 200, archiveProduct(token, params[0]))
        }
        if (method === 'GET' && (params = match(p, /^\/api\/gateway\/products\/([^/]+)$/))) {
          return json(res, 200, getProduct(params[0]))
        }
        if (method === 'POST' && p === '/api/gateway/customers') return json(res, 201, createCustomer(token, body))
        if (method === 'GET' && p === '/api/gateway/customers') return json(res, 200, listCustomers(token))
        if (method === 'GET' && (params = match(p, /^\/api\/gateway\/customers\/([^/]+)$/))) {
          return json(res, 200, getCustomer(params[0]))
        }

        // Payment links
        if (method === 'GET' && p === '/api/gateway/links') return json(res, 200, listLinks(token))
        if (method === 'POST' && p === '/api/gateway/links') return json(res, 201, createLink(token, body))
        if (method === 'POST' && (params = match(p, /^\/api\/gateway\/links\/([^/]+)\/close$/))) {
          return json(res, 200, closeLink(token, params[0]))
        }
        if (method === 'POST' && (params = match(p, /^\/api\/gateway\/links\/([^/]+)\/duplicate$/))) {
          return json(res, 201, duplicateLink(token, params[0]))
        }

        // Payments, refunds and exports. Refresh partner state first so a
        // revoked acceptance can never be used for a legacy connection payment.
        if (method === 'POST' && p === '/api/gateway/pay') {
          await prepareNadi(token, true)
          return json(res, 200, payLink(token, body))
        }
        if (method === 'GET' && p === '/api/gateway/payments/export.csv') {
          return text(res, 200, exportPaymentsCsv(token), 'text/csv; charset=utf-8', 'amanat-payments.csv')
        }
        if (method === 'GET' && p === '/api/gateway/payments') {
          return json(res, 200, listPayments(token, {
            state: url.searchParams.get('state') || undefined,
            provider: url.searchParams.get('provider') || undefined,
            q: url.searchParams.get('q') || undefined,
            limit: url.searchParams.get('limit') || undefined,
          }))
        }
        if (method === 'POST' && (params = match(p, /^\/api\/gateway\/payments\/([^/]+)\/refund$/))) {
          return json(res, 200, refundPayment(token, params[0], body.reason || 'merchant refund'))
        }

        // Payouts
        if (method === 'POST' && p === '/api/gateway/payouts') return json(res, 201, requestPayout(token, body))
        if (method === 'GET' && p === '/api/gateway/payouts') return json(res, 200, listPayouts(token))

        // Developers: API keys
        if (method === 'POST' && p === '/api/gateway/api-keys') return json(res, 201, createApiKey(token, body))
        if (method === 'GET' && p === '/api/gateway/api-keys') return json(res, 200, listApiKeys(token))
        if (method === 'POST' && (params = match(p, /^\/api\/gateway\/api-keys\/([^/]+)\/revoke$/))) {
          return json(res, 200, revokeApiKey(token, params[0]))
        }

        // Developers: webhooks (simulated locally, never called out)
        if (method === 'POST' && p === '/api/gateway/webhooks') return json(res, 201, createWebhook(token, body))
        if (method === 'GET' && p === '/api/gateway/webhooks') return json(res, 200, listWebhooks(token))
        if (method === 'POST' && (params = match(p, /^\/api\/gateway\/webhooks\/([^/]+)\/simulate$/))) {
          return json(res, 200, simulateWebhook(token, params[0], body))
        }
        if (method === 'GET' && (params = match(p, /^\/api\/gateway\/webhooks\/([^/]+)\/deliveries$/))) {
          return json(res, 200, listWebhookDeliveries(token, params[0]))
        }

        if (method === 'GET' && p === '/api/gateway/analytics') return json(res, 200, merchantAnalytics(token))
      }

      if (method === 'POST' && p === '/api/principals') return json(res, 201, core.registerPrincipal(body))
      if (method === 'GET' && (params = match(p, /^\/api\/principals\/([^/]+)$/))) {
        return json(res, 200, core.getPrincipal(params[0]))
      }

      if (method === 'POST' && p === '/api/mandates') return json(res, 201, core.createMandate(body))
      if (method === 'GET' && p === '/api/mandates') return json(res, 200, core.listMandates())
      if (method === 'POST' && (params = match(p, /^\/api\/mandates\/([^/]+)\/children$/))) {
        return json(res, 201, core.createChildMandate(body))
      }
      if (method === 'POST' && (params = match(p, /^\/api\/mandates\/([^/]+)\/suspend$/))) {
        return json(res, 200, core.setMandateState(params[0], 'SUSPENDED', body.actor))
      }
      if (method === 'POST' && (params = match(p, /^\/api\/mandates\/([^/]+)\/resume$/))) {
        return json(res, 200, core.setMandateState(params[0], 'ACTIVE', body.actor))
      }
      if (method === 'POST' && (params = match(p, /^\/api\/mandates\/([^/]+)\/revoke$/))) {
        return json(res, 200, core.revokeMandate(params[0], body))
      }
      if (method === 'GET' && (params = match(p, /^\/api\/mandates\/([^/]+)$/))) {
        return json(res, 200, core.getMandate(params[0]))
      }

      if (method === 'POST' && p === '/api/attestations') return json(res, 201, core.registerAttestation(body))
      if (method === 'GET' && (params = match(p, /^\/api\/attestations\/([^/]+)$/))) {
        return json(res, 200, core.getAttestation(params[0]))
      }

      if (method === 'POST' && p === '/api/charges') return json(res, 200, core.attemptCharge(body))
      if (method === 'GET' && (params = match(p, /^\/api\/charges\/([^/]+)$/))) {
        return json(res, 200, core.chargeDetail(params[0]))
      }

      if (method === 'POST' && (params = match(p, /^\/api\/locks\/([^/]+)\/release$/))) {
        return json(res, 200, core.finalizeLock(params[0], 'release', body.reason || 'operator release'))
      }
      if (method === 'POST' && (params = match(p, /^\/api\/locks\/([^/]+)\/cancel$/))) {
        return json(res, 200, core.finalizeLock(params[0], 'cancel', body.reason || 'operator cancel'))
      }
      if (method === 'GET' && (params = match(p, /^\/api\/locks\/([^/]+)$/))) {
        const lock = one('SELECT * FROM escrow_locks WHERE id = ?', params[0])
        if (!lock) throw new core.AppError('lock not found', 404)
        return json(res, 200, lock)
      }
      if (method === 'GET' && (params = match(p, /^\/api\/settlements\/([^/]+)$/))) {
        const settlement = one('SELECT * FROM settlements WHERE id = ?', params[0])
        if (!settlement) throw new core.AppError('settlement not found', 404)
        return json(res, 200, settlement)
      }

      if (method === 'GET' && p === '/api/receipts') return json(res, 200, core.listReceipts())
      if (method === 'GET' && (params = match(p, /^\/api\/receipts\/([^/]+)\/verify$/))) {
        return json(res, 200, core.verifyReceipt(params[0]))
      }
      if (method === 'POST' && (params = match(p, /^\/api\/receipts\/([^/]+)\/disclose$/))) {
        return json(res, 200, createDisclosure(params[0], body.reveal ?? [], body.holder))
      }
      if (method === 'GET' && p === '/api/disclosures') return json(res, 200, listDisclosures())
      if (method === 'GET' && (params = match(p, /^\/api\/disclosures\/([^/]+)\/verify$/))) {
        return json(res, 200, verifyDisclosure(params[0]))
      }
      if (method === 'GET' && p === '/api/consent-events') {
        return json(res, 200, core.consentEvents(Number(url.searchParams.get('limit') || 200)))
      }

      // UPI Autopay / eMandate
      if (method === 'POST' && p === '/api/emandates') return json(res, 201, core.createEmandate(body))
      if (method === 'GET' && p === '/api/emandates') return json(res, 200, core.listEmandates())
      if (method === 'GET' && (params = match(p, /^\/api\/emandates\/([^/]+)$/))) {
        return json(res, 200, core.getEmandate(params[0]))
      }
      if (method === 'POST' && (params = match(p, /^\/api\/emandates\/([^/]+)\/state$/))) {
        return json(res, 200, core.setEmandateState(params[0], body))
      }

      // Signed partner webhooks
      if (method === 'POST' && p === '/api/webhooks/partner') {
        return json(res, 200, core.processPartnerWebhook(body))
      }

      // Disputes and arbitration
      if (method === 'POST' && p === '/api/disputes') return json(res, 201, openDispute(body))
      if (method === 'GET' && p === '/api/disputes') return json(res, 200, listDisputes())
      if (method === 'GET' && (params = match(p, /^\/api\/disputes\/([^/]+)$/))) {
        return json(res, 200, getDispute(params[0]))
      }
      if (method === 'POST' && (params = match(p, /^\/api\/disputes\/([^/]+)\/decide$/))) {
        return json(res, 200, decideDispute({ ...body, dispute_id: params[0] }))
      }

      // Reconciliation
      if (method === 'POST' && p === '/api/reconciliation') return json(res, 201, runReconciliation(body))
      if (method === 'GET' && p === '/api/reconciliation') return json(res, 200, listReconciliations())
      if (method === 'GET' && (params = match(p, /^\/api\/reconciliation\/([^/]+)\/verify$/))) {
        return json(res, 200, verifyReconciliation(params[0]))
      }
      if (method === 'GET' && (params = match(p, /^\/api\/reconciliation\/([^/]+)$/))) {
        return json(res, 200, getReconciliation(params[0]))
      }

      // DPDP readiness
      if (method === 'POST' && p === '/api/privacy/notices') return json(res, 201, createPrivacyNotice(body))
      if (method === 'GET' && p === '/api/privacy/notices') return json(res, 200, listPrivacyNotices())
      if (method === 'POST' && p === '/api/privacy/consents') return json(res, 201, recordPrivacyConsent(body))
      if (method === 'POST' && (params = match(p, /^\/api\/privacy\/consents\/([^/]+)\/withdraw$/))) {
        return json(res, 200, withdrawPrivacyConsent({ ...body, consent_id: params[0] }))
      }
      if (method === 'POST' && p === '/api/privacy/rights') return json(res, 201, openRightsRequest(body))
      if (method === 'GET' && p === '/api/privacy/rights') return json(res, 200, listRightsRequests())

      if (p.startsWith('/api/admin/')) {
        requireAdmin(req, url)
        if (method === 'GET' && p === '/api/admin/overview') return json(res, 200, core.overview())
        if (method === 'GET' && p === '/api/admin/gateway/overview') return json(res, 200, gatewayOverview())
        if (
          method === 'GET' &&
          (params = match(
            p,
            /^\/api\/admin\/gateway\/(users|connections|connection-requests|identities|partner-accounts|products|customers|links|payments|settlements|payouts|api-keys|webhooks|events)$/,
          ))
        ) {
          return json(res, 200, gatewayAdmin(params[0] as any))
        }
        if (method === 'GET' && (params = match(p, /^\/api\/admin\/gateway\/users\/([^/]+)$/))) {
          return json(res, 200, gatewayAdminUser(params[0]))
        }
        if (method === 'GET' && p === '/api/admin/gateway/checkout-intents') {
          return json(res, 200, checkoutIntentsAdmin())
        }
        if (method === 'GET' && p === '/api/admin/gateway/balances') {
          return json(res, 200, gatewayAdminBalances())
        }
        if (method === 'GET' && p === '/api/admin/gateway/activity') {
          return json(res, 200, core.auditEvents(Number(url.searchParams.get('limit') || 300)))
        }
        if (method === 'POST' && (params = match(p, /^\/api\/admin\/gateway\/actions\/([a-z-]+)$/))) {
          return json(res, 200, gatewayAdminAction(params[0], body))
        }
        if (method === 'GET' && p === '/api/admin/mandates') return json(res, 200, core.listMandates())
        if (method === 'GET' && p === '/api/admin/charges') return json(res, 200, core.listCharges())
        if (method === 'GET' && p === '/api/admin/locks') return json(res, 200, core.listLocks())
        if (method === 'GET' && p === '/api/admin/attestations') return json(res, 200, core.listAttestations())
        if (method === 'GET' && p === '/api/admin/receipts') return json(res, 200, core.listReceipts())
        if (method === 'GET' && p === '/api/admin/disclosures') return json(res, 200, listDisclosures())
        if (method === 'GET' && p === '/api/admin/consent-ledger') return json(res, 200, core.consentEvents(Number(url.searchParams.get('limit') || 200)))
        if (method === 'GET' && p === '/api/admin/audit') return json(res, 200, core.auditEvents(Number(url.searchParams.get('limit') || 200)))
        if (method === 'GET' && p === '/api/admin/chains') return json(res, 200, core.verifyChains())
        if (method === 'GET' && p === '/api/admin/emandates') return json(res, 200, core.listEmandates())
        if (method === 'GET' && p === '/api/admin/disputes') return json(res, 200, listDisputes())
        if (method === 'GET' && p === '/api/admin/reconciliation') return json(res, 200, listReconciliations())
        if (method === 'GET' && p === '/api/admin/privacy') return json(res, 200, privacyOverview())
        if (method === 'GET' && p === '/api/admin/privacy/rights') return json(res, 200, listRightsRequests())
        if (method === 'GET' && p === '/api/admin/security') {
          return json(res, 200, { kill_switch: core.killSwitchOn() ? 'ON' : 'OFF', peak_hour_policy: core.peakHourPolicy() })
        }
        if (method === 'POST' && p === '/api/admin/kill-switch') {
          return json(res, 200, core.setKillSwitch(body.on === true || body.on === 'ON', body.actor || 'operator'))
        }
        if (method === 'POST' && (params = match(p, /^\/api\/privacy\/rights\/([^/]+)\/close$/))) {
          return json(res, 200, closeRightsRequest(params[0], body))
        }
        if (method === 'GET' && (params = match(p, /^\/api\/admin\/export\/([^/]+)$/))) {
          const csv = core.exportCsv(params[0])
          return text(res, 200, csv.content, 'text/csv; charset=utf-8', csv.filename)
        }
        if (method === 'POST' && p === '/api/admin/override') {
          const approvals = Array.isArray(body.approvals) ? body.approvals : []
          if (approvals.length < 2 || new Set(approvals).size < 2) {
            throw new core.AppError('dual control requires two distinct approvals')
          }
          core.appendAudit('admin', 'dual_control_override', String(body.target ?? 'none'), {
            action: body.action ?? 'unspecified',
            approvals,
          })
          return json(res, 200, { ok: true, note: 'Override recorded. No funds moved by this endpoint.' })
        }
      }

      return json(res, 404, { error: { code: 'NOT_FOUND', message: 'route not found' } })
    } catch (error) {
      if (error instanceof core.AppError) {
        return json(res, error.status, { error: { code: error.code, message: error.message } })
      }
      console.error('[amanat] unhandled error', error)
      return json(res, 500, { error: { code: 'INTERNAL', message: 'internal error' } })
    }
  })
}

export function startServer() {
  const server = createServer()
  server.listen(PORT, HOST, () => {
    console.log(`SNSX Fin System · Amanat Pay Gateway listening on http://${HOST}:${PORT}`)
    console.log('Sandbox only — no real money, no bank connection.')
  })
  return server
}
