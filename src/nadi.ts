/**
 * Server-to-server client for the Nadi Admin integration API.
 *
 * Amanat never invents an SNSX/Nadi account. It reads the accounts that Nadi
 * Admin holds for a matching registered phone, and it creates link requests
 * that can only be decided inside the SNSX Bank or Nadi Pay Android app.
 */

export type NadiProvider = 'SNSX_BANK' | 'NADI_PAY'

export type NadiAccount = {
  remoteAccountId: string
  remoteUserId: string
  provider: NadiProvider
  providerLabel: string
  accountRef: string
  accountRefMasked: string
  holderName: string
  phone: string
  phoneMasked: string
  registeredAt: number
  status: 'ACTIVE'
  verified: boolean
  metadata: Record<string, any>
}

export type NadiRequestStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'revoked'

export type NadiLinkRequest = {
  id: string
  requestRef: string
  amanatUserId: string
  amanatName: string
  amanatPhoneMasked: string
  provider: NadiProvider
  providerLabel: string
  nadiUserId: string
  accountId: string | null
  accountRef: string
  accountRefMasked: string
  holderName: string
  status: NadiRequestStatus
  note: string | null
  reason: string | null
  createdAt: number
  decidedAt: number | null
  decidedBy: string | null
  link: { id: string; status: string; createdAt: number; revokedAt: number | null } | null
}

export class NadiIntegrationError extends Error {
  status: number
  code: string
  constructor(message: string, status = 502, code = 'NADI_INTEGRATION_ERROR') {
    super(message)
    this.name = 'NadiIntegrationError'
    this.status = status
    this.code = code
  }
}

export function nadiIntegrationConfig() {
  const baseUrl = String(process.env.NADI_INTEGRATION_URL || '').trim().replace(/\/+$/, '')
  const key = String(process.env.NADI_INTEGRATION_KEY || '').trim()
  return { enabled: Boolean(baseUrl && key), baseUrl, key }
}

export function isNadiIntegrationEnabled(): boolean {
  return nadiIntegrationConfig().enabled
}

export function normalisePhone(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '').slice(-10)
}

export function samePhone(left: unknown, right: unknown): boolean {
  const phone = normalisePhone(left)
  return phone.length === 10 && phone === normalisePhone(right)
}

function validProvider(value: unknown): value is NadiProvider {
  return value === 'SNSX_BANK' || value === 'NADI_PAY'
}

async function nadiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { enabled, baseUrl, key } = nadiIntegrationConfig()
  if (!enabled) {
    throw new NadiIntegrationError(
      'SNSX Bank / Nadi app integration is not configured on this Amanat server',
      503,
      'NADI_NOT_CONFIGURED',
    )
  }
  let response: Response
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        accept: 'application/json',
        'x-amanat-key': key,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(6000),
    })
  } catch (error) {
    throw new NadiIntegrationError(
      `Nadi Admin is unreachable: ${error instanceof Error ? error.message : 'network error'}`,
      502,
      'NADI_UNREACHABLE',
    )
  }
  const text = await response.text()
  let decoded: any = null
  try {
    decoded = text ? JSON.parse(text) : null
  } catch {
    decoded = null
  }
  if (!response.ok) {
    throw new NadiIntegrationError(
      String(decoded?.error || `Nadi Admin rejected the request (${response.status})`),
      response.status,
      'NADI_REJECTED',
    )
  }
  return decoded as T
}

export async function nadiAccountsForPhone(phone: string): Promise<NadiAccount[]> {
  const normalized = normalisePhone(phone)
  if (normalized.length !== 10) throw new NadiIntegrationError('valid 10-digit phone required', 400, 'PHONE_INVALID')
  // Nadi Admin matches the final ten digits, so send the canonical digits
  // without assuming a country code. This stays correct for +91… and bare
  // ten-digit registrations alike.
  const result = await nadiFetch<{ accounts?: unknown }>(
    `/api/amanat/integration/accounts?phone=${encodeURIComponent(normalized)}`,
  )
  const accounts = Array.isArray(result?.accounts) ? result.accounts : []
  return accounts
    .filter((row: any) => row && validProvider(row.provider) && row.remoteAccountId && row.remoteUserId)
    .map((row: any) => ({
      remoteAccountId: String(row.remoteAccountId),
      remoteUserId: String(row.remoteUserId),
      provider: row.provider,
      providerLabel: String(row.providerLabel || (row.provider === 'SNSX_BANK' ? 'SNSX Bank' : 'Nadi Pay')),
      accountRef: String(row.accountRef || ''),
      accountRefMasked: String(row.accountRefMasked || ''),
      holderName: String(row.holderName || ''),
      phone: String(row.phone || ''),
      phoneMasked: String(row.phoneMasked || ''),
      registeredAt: Number(row.registeredAt || 0),
      status: 'ACTIVE' as const,
      verified: Boolean(row.verified),
      metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    }))
}

export async function createNadiLinkRequest(input: {
  amanatUserId: string
  amanatName: string
  amanatPhone: string
  provider: NadiProvider
  remoteUserId: string
  remoteAccountId?: string | null
  requestRef: string
  note?: string
}): Promise<{ request: NadiLinkRequest; created: boolean }> {
  return nadiFetch('/api/amanat/integration/link-requests', {
    method: 'POST',
    body: JSON.stringify({
      amanatUserId: input.amanatUserId,
      amanatName: input.amanatName,
      amanatPhone: input.amanatPhone,
      provider: input.provider,
      remoteUserId: input.remoteUserId,
      remoteAccountId: input.remoteAccountId || undefined,
      requestRef: input.requestRef,
      note: input.note || undefined,
    }),
  })
}

export async function nadiLinkRequestsForUser(amanatUserId: string): Promise<NadiLinkRequest[]> {
  const result = await nadiFetch<{ requests?: unknown }>(
    `/api/amanat/integration/link-requests?amanatUserId=${encodeURIComponent(amanatUserId)}`,
  )
  return Array.isArray(result?.requests) ? (result.requests as NadiLinkRequest[]) : []
}

export async function cancelNadiLinkRequest(remoteRequestId: string): Promise<void> {
  await nadiFetch(`/api/amanat/integration/link-requests/${encodeURIComponent(remoteRequestId)}/cancel`, {
    method: 'POST',
  })
}

export async function revokeNadiLinkRequest(remoteRequestId: string): Promise<void> {
  await nadiFetch(`/api/amanat/integration/link-requests/${encodeURIComponent(remoteRequestId)}/revoke`, {
    method: 'POST',
  })
}

/* -------------------------------------------------------------------------- */
/* Hosted checkout · payment intents                                           */
/* -------------------------------------------------------------------------- */

export type NadiCheckoutMode = 'SNSX_BANK' | 'NADI_PAY' | 'QR'

export type NadiPaymentIntent = {
  intentRef: string
  state: string
  paidAt?: number | null
  receiptRef?: string | null
  approvalRef?: string | null
  changeNoteIds?: string[]
  reason?: string | null
  events?: Array<{ state: string; at: number; detail?: string | null }>
}

/** sPIN only unlocks the flow; the banking PIN is never sent to this surface. */
export async function nadiVerifySpin(input: { phone: string; spin: string }) {
  return nadiFetch<{ ok: boolean; verifiedAt?: number; error?: string }>(
    '/api/amanat/integration/spin/verify',
    { method: 'POST', body: JSON.stringify({ phone: input.phone, spin: input.spin }) },
  )
}

export async function nadiCreatePaymentIntent(input: {
  intentRef: string
  phone: string
  amountPaise: number
  mode: NadiCheckoutMode
  payerName?: string
  payerEmail?: string
  merchantName?: string
}): Promise<NadiPaymentIntent> {
  return nadiFetch<NadiPaymentIntent>('/api/amanat/integration/payment-intents', {
    method: 'POST',
    body: JSON.stringify({
      intentRef: input.intentRef,
      phone: input.phone,
      amountPaise: input.amountPaise,
      mode: input.mode,
      payerName: input.payerName || undefined,
      payerEmail: input.payerEmail || undefined,
      merchantName: input.merchantName || undefined,
    }),
  })
}

export async function nadiGetPaymentIntent(intentRef: string): Promise<NadiPaymentIntent> {
  return nadiFetch<NadiPaymentIntent>(
    `/api/amanat/integration/payment-intents/${encodeURIComponent(intentRef)}`,
  )
}

export async function nadiPayWithNotes(input: {
  intentRef: string
  phone: string
  amountPaise: number
  noteIds: string[]
  idempotencyKey: string
  mode?: NadiCheckoutMode
  payerName?: string
  payerEmail?: string
  merchantName?: string
}): Promise<NadiPaymentIntent & { paidPaise?: number; settledAt?: number }> {
  return nadiFetch<NadiPaymentIntent & { paidPaise?: number; settledAt?: number }>(
    '/api/amanat/integration/note-payments',
    {
      method: 'POST',
      body: JSON.stringify({
        intentRef: input.intentRef,
        phone: input.phone,
        amountPaise: input.amountPaise,
        noteIds: input.noteIds,
        idempotencyKey: input.idempotencyKey,
        mode: input.mode || undefined,
        payerName: input.payerName || undefined,
        payerEmail: input.payerEmail || undefined,
        merchantName: input.merchantName || undefined,
      }),
    },
  )
}
