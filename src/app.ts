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

const PORT = Number(process.env.AMANAT_PORT || 8811)
const HOST = process.env.AMANAT_HOST || '127.0.0.1'
const ADMIN_TOKEN = process.env.AMANAT_ADMIN_TOKEN || 'sandbox-admin'
const MAX_BODY = 1024 * 1024

function json(res: http.ServerResponse, status: number, body: any) {
  const payload = JSON.stringify(body, null, 2)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function text(res: http.ServerResponse, status: number, body: string, contentType: string, filename?: string) {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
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

function match(pathname: string, pattern: RegExp): string[] | null {
  const result = pattern.exec(pathname)
  return result ? result.slice(1) : null
}

export function createServer() {
  const consoleHtml = readFileSync(path.join(process.cwd(), 'public', 'admin.html'))
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${HOST}`)
      const p = url.pathname
      const method = req.method || 'GET'

      if (method === 'GET' && (p === '/' || p === '/admin')) {
        return text(res, 200, consoleHtml.toString('utf8'), 'text/html; charset=utf-8')
      }
      if (method === 'GET' && p === '/health') {
        return json(res, 200, {
          status: 'ok',
          project: 'Amanat Zero',
          sandbox: true,
          real_money: false,
          chains: core.verifyChains().ok,
        })
      }
      if (method === 'GET' && p === '/api/meta') {
        return json(res, 200, {
          name: 'Amanat Zero',
          tagline: 'Pay with rules, not just a tap.',
          phase: 'sandbox',
          real_money: false,
          fee_policy: '0% Amanat platform fee on UPI; partner/rail MDR shown separately when live',
          rails: core.rails(),
          admin_token_env: 'AMANAT_ADMIN_TOKEN',
        })
      }
      if (method === 'GET' && p === '/api/rails') return json(res, 200, core.rails())
      if (method === 'POST' && p === '/api/demo/run') return json(res, 200, runDemo())

      const body = method === 'POST' ? await readJson(req) : {}

      if (method === 'POST' && p === '/api/principals') return json(res, 201, core.registerPrincipal(body))
      let params: string[] | null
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
    console.log(`Amanat Zero sandbox listening on http://${HOST}:${PORT}`)
    console.log('Sandbox only — no real money, no bank connection.')
  })
  return server
}
