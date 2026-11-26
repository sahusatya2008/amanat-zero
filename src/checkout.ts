import { randomBytes, randomUUID } from 'node:crypto'
import { canonical, DOMAIN } from './crypto.ts'
import { AppError, appendAudit, killSwitchOn, signAsServer } from './core.ts'
import { many, one, run, transaction } from './db.ts'
import {
  nadiCreatePaymentIntent,
  nadiGetPaymentIntent,
  nadiPayWithNotes,
  normalisePhone,
  nadiVerifySpin,
  type NadiCheckoutMode,
} from './nadi.ts'

/**
 * Hosted checkout for Amanat payment links.
 *
 * A payer does not need an Amanat dashboard account: the only identity that
 * matters is the phone registered in SNSX Bank / Nadi Pay, and the decision is
 * always made in that Android app. Amanat only creates an opaque intent,
 * forwards sPIN to start the bank flow, polls the decision, and records the
 * signed receipt. No web or operator endpoint can approve a payment.
 */

export const CHECKOUT_MODES: NadiCheckoutMode[] = ['SNSX_BANK', 'NADI_PAY', 'QR']
const TERMINAL_STATES = new Set(['SETTLED', 'FAILED', 'CANCELLED', 'EXPIRED'])

function queueEvent(eventType: string, targetApp: string, payload: any, externalId: string | null = null) {
  run(
    `INSERT INTO gateway_events(id, event_type, target_app, external_id, payload_json, state, created_at)
     VALUES(?,?,?,?,?,'QUEUED',?)`,
    'evt_' + randomUUID(),
    eventType,
    targetApp,
    externalId,
    canonical(payload),
    Date.now(),
  )
}

function integrationFailure(error: unknown): AppError {
  if (error instanceof AppError) return error
  return new AppError(
    error instanceof Error ? error.message : 'Nadi Admin integration failed',
    502,
    'NADI_INTEGRATION_UNAVAILABLE',
  )
}

function userForPhone(digits: string) {
  return (many<any>('SELECT * FROM gateway_users').find((row) => normalisePhone(row.phone) === digits) || null)
}

function validPhone(value: unknown): string {
  const digits = normalisePhone(value)
  if (digits.length !== 10) throw new AppError('enter the 10-digit phone registered with SNSX Bank / Nadi Pay')
  return digits
}

function validPayerName(value: unknown): string {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
  if (name.length < 2) throw new AppError('enter the payer name for the receipt', 400, 'PAYER_NAME_REQUIRED')
  return name
}

function validPayerEmail(value: unknown): string {
  const email = String(value ?? '').trim().toLowerCase().slice(0, 160)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw new AppError('enter a valid email address for the receipt', 400, 'PAYER_EMAIL_INVALID')
  }
  return email
}

function validMode(value: unknown): NadiCheckoutMode {
  if (!CHECKOUT_MODES.includes(value as NadiCheckoutMode)) {
    throw new AppError('mode must be SNSX_BANK, NADI_PAY or QR')
  }
  return value as NadiCheckoutMode
}

function validNoteIdsOrEmpty(value: unknown): string[] {
  if (value === undefined || value === null || value === '') return []
  return validNoteIds(value)
}

function validNoteIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) {
    throw new AppError('enter at least one Nadi note ID', 400, 'NOTE_IDS_REQUIRED')
  }
  if (value.length > 50) throw new AppError('at most 50 note IDs can be used in one payment')
  // Nadi signed note IDs are lowercase SHA-256 hex; spendable short codes are
  // uppercase. Preserve the exact form instead of forcing one case.
  const ids = value.map((entry) => String(entry || '').trim())
  if (ids.some((entry) => !/^[A-Za-z0-9_-]{6,64}$/.test(entry))) {
    throw new AppError('note IDs must be 6–64 letters, digits, dashes or underscores')
  }
  if (new Set(ids).size !== ids.length) throw new AppError('a note ID cannot be used twice in one payment')
  return ids
}

/** Opaque, signed QR payload. Nadi scans this and confirms the amount in-app. */
export function linkQrPayload(link: any, intentRef?: string | null) {
  const merchant = one<any>('SELECT name, business_name FROM gateway_users WHERE id = ?', link.merchant_id)
  const fields: Record<string, any> = {
    v: 1,
    kind: 'AMANAT_PAYMENT_LINK',
    slug: link.slug,
    amountPaise: Number(link.amount_paise),
    currency: 'INR',
    merchant: merchant?.business_name || merchant?.name || 'Amanat merchant',
    mode: 'QR',
    sandbox: true,
    createdAt: Number(link.created_at),
  }
  // A live checkout QR carries the intent ref so the Nadi app settles the
  // exact intent Amanat is polling. The static link QR never does.
  if (intentRef) fields.intentRef = String(intentRef)
  return 'AMANATPAY1.' + Buffer.from(canonical({ ...fields, sig: signAsServer(DOMAIN.gateway, fields) })).toString('base64url')
}

function loadOpenLink(slug: string) {
  const link = one<any>('SELECT * FROM payment_links WHERE slug = ?', slug)
  if (!link) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  if (link.state !== 'OPEN') {
    throw new AppError(
      link.state === 'CLOSED'
        ? 'This payment link was closed by the merchant. Ask for a new link.'
        : 'This payment link is no longer open. Ask for a new link.',
      409,
      'LINK_CLOSED',
    )
  }
  if (link.expires_at && Date.now() > Number(link.expires_at)) {
    throw new AppError('This payment link has expired. Ask the merchant for a new link.', 409, 'LINK_EXPIRED')
  }
  return link
}

function assertPayerAllowed(link: any, digits: string, registeredUser: any | null) {
  const merchant = one<any>('SELECT phone FROM gateway_users WHERE id = ?', link.merchant_id)
  if (merchant && normalisePhone(merchant.phone) === digits) {
    throw new AppError(
      'You are signed in with the merchant phone that owns this link. Use the SNSX Bank / Nadi account of the paying person instead.',
      403,
      'OWN_LINK',
    )
  }
  if (link.customer_id) {
    const customer = one<any>('SELECT * FROM gateway_customers WHERE id = ?', link.customer_id)
    if (customer) {
      const bound = customer.phone ? normalisePhone(customer.phone) === digits : registeredUser?.id === link.customer_id
      if (!bound) {
        throw new AppError(
          'This link is bound to a specific customer. Sign in with / use the phone registered for that customer, or ask the merchant for a new link.',
          403,
          'CUSTOMER_MISMATCH',
        )
      }
    }
  }
}

function checkoutView(row: any) {
  const merchant = one<any>('SELECT name, business_name FROM gateway_users WHERE id = ?', row.merchant_id)
  const link = one<any>('SELECT * FROM payment_links WHERE id = ?', row.link_id)
  const payerTxn = row.payment_id
    ? one<any>('SELECT id FROM gateway_payer_transactions WHERE payment_id = ?', row.payment_id)
    : null
  return {
    intentId: row.id,
    intentRef: row.intent_ref,
    state: row.state,
    payerName: row.payer_name || null,
    payerEmail: row.payer_email || null,
    payerPhoneMasked: row.payer_phone ? `••••${String(row.payer_phone).slice(-4)}` : null,
    payerTransactionId: payerTxn?.id || null,
    pollingToken: row.polling_token,
    mode: row.mode,
    amountPaise: Number(row.amount_paise),
    merchantName: merchant?.business_name || merchant?.name || 'Amanat merchant',
    qrPayload: link ? linkQrPayload(link, row.intent_ref) : null,
    approvalRef: row.approval_ref || null,
    paidAt: row.paid_at || null,
    settledAt: row.settled_at || null,
    receiptRef: row.receipt_ref || null,
    paymentId: row.payment_id || null,
    changeNoteIds: row.change_note_ids_json ? JSON.parse(row.change_note_ids_json) : [],
    noteIds: row.note_ids_json ? JSON.parse(row.note_ids_json) : [],
    reason: row.last_error || row.remote_state || null,
    verificationPath: row.payment_id ? `/api/gateway/payments/${row.payment_id}/verify` : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    expiresAt: row.expires_at ? Number(row.expires_at) : null,
    notice: 'Sandbox only. No real money moves; the SNSX Bank or Nadi Pay app makes every approval.',
  }
}

function loadIntent(id: string, token: string) {
  const row = one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ? AND polling_token = ?', id, token)
  if (!row) throw new AppError('checkout intent not found or invalid polling token', 404, 'NOT_FOUND')
  return row
}

function settleIntent(row: any, remote: any) {
  if (row.state === 'SETTLED') return checkoutView(row)
  if (row.state === 'FAILED' || row.state === 'CANCELLED' || row.state === 'EXPIRED') {
    throw new AppError(`payment intent is ${row.state.toLowerCase()}`, 409, 'INTENT_STATE')
  }
  const link = one<any>('SELECT * FROM payment_links WHERE id = ?', row.link_id)
  if (!link) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  const merchant = one<any>('SELECT name, business_name FROM gateway_users WHERE id = ?', link.merchant_id)
  const provider = row.mode === 'SNSX_BANK' ? 'SNSX_BANK' : 'NADI_PAY'
  const merchantName = merchant?.business_name || merchant?.name || 'Amanat merchant'
  const paymentId = 'pay_' + randomUUID()
  const payerTxnId = 'ptx_' + randomUUID()
  const railRef = remote?.railRef || `CHECKOUT-${randomUUID()}`
  const receiptRef = String(remote?.receiptRef || row.receipt_ref || railRef)
  const changeJson = Array.isArray(remote?.changeNoteIds) && remote.changeNoteIds.length
    ? canonical(remote.changeNoteIds.map((entry: unknown) => String(entry)))
    : row.change_note_ids_json
  const notesUsed = Boolean(changeJson && JSON.parse(changeJson).length) || Boolean(row.note_ids_json && JSON.parse(row.note_ids_json).length)
  const createdAt = Date.now()
  const fields = {
    id: paymentId,
    link_id: link.id,
    payer_id: row.payer_user_id || `guest_${row.payer_phone}`,
    merchant_id: link.merchant_id,
    amount_paise: Number(row.amount_paise),
    platform_fee_paise: 0,
    provider,
    rail_ref: railRef,
    payer_connection_id: undefined,
    merchant_connection_id: link.settlement_connection_id || undefined,
    created_at: createdAt,
  }
  return transaction(() => {
    run(
      `INSERT INTO gateway_payments(id, link_id, slug, payer_id, payer_name, payer_email, payer_phone, merchant_id, amount_paise,
        platform_fee_paise, provider, account_ref, state, rail_ref, signature, idempotency_key, customer_id,
        payer_connection_id, merchant_connection_id, settlement_account_ref, created_at, settled_at,
        payment_mode, intent_ref, change_note_ids_json, receipt_ref)
       VALUES(?,?,?,?,?,?,?,?,?,0,?,?,'SETTLED',?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      paymentId,
      link.id,
      link.slug,
      fields.payer_id,
      row.payer_name,
      row.payer_email || null,
      row.payer_phone,
      link.merchant_id,
      Number(row.amount_paise),
      provider,
      `PAYER-${row.payer_phone.slice(-4)}`,
      railRef,
      signAsServer(DOMAIN.gateway, fields),
      row.idempotency_key,
      link.customer_id || null,
      null,
      link.settlement_connection_id || null,
      link.settlement_account_ref || null,
      createdAt,
      createdAt,
      row.mode,
      row.intent_ref,
      changeJson || null,
      receiptRef,
    )
    const settlementId = 'gset_' + randomUUID()
    run(
      `INSERT INTO gateway_settlements(id, payment_id, merchant_id, amount_paise, provider, account_ref,
        connection_id, external_id, state, created_at)
       VALUES(?,?,?,?,?,?,?,?,'SETTLED',?)`,
      settlementId,
      paymentId,
      link.merchant_id,
      Number(row.amount_paise),
      provider,
      link.settlement_account_ref || null,
      link.settlement_connection_id || null,
      link.settlement_external_id || null,
      createdAt,
    )
    run(
      `INSERT INTO gateway_payer_transactions(id, payer_id, payer_phone, payer_name, payer_email, payment_id,
        intent_ref, link_id, slug, merchant_id, amount_paise, provider, payment_mode, state,
        receipt_ref, rail_ref, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'SETTLED',?,?,?)`,
      payerTxnId,
      fields.payer_id,
      row.payer_phone,
      row.payer_name,
      row.payer_email || null,
      paymentId,
      row.intent_ref,
      link.id,
      link.slug,
      link.merchant_id,
      Number(row.amount_paise),
      provider,
      row.mode,
      receiptRef,
      railRef,
      createdAt,
    )
    run(
      `UPDATE gateway_checkout_intents
       SET state = 'SETTLED', remote_state = ?, receipt_ref = ?, change_note_ids_json = COALESCE(?, change_note_ids_json),
           payment_id = ?, settled_at = ?, updated_at = ?
       WHERE id = ?`,
      String(remote?.state || 'PAID'),
      receiptRef,
      changeJson || null,
      paymentId,
      createdAt,
      createdAt,
      row.id,
    )
    if ((JSON.parse(link.conditions_json || '[]') as any[]).some((c) => c.type === 'single_use')) {
      run("UPDATE payment_links SET state = 'CLOSED' WHERE id = ?", link.id)
    }
    queueEvent('PAYMENT_SETTLED', 'SNSX_FIN_SYSTEM', {
      payment_id: paymentId,
      payer_transaction_id: payerTxnId,
      intent_ref: row.intent_ref,
      link_id: link.id,
      merchant_name: merchantName,
      payer_name: row.payer_name,
      payer_email: row.payer_email || null,
      amount_paise: Number(row.amount_paise),
      mode: row.mode,
      rail_ref: railRef,
      receipt_ref: receiptRef,
      change_note_ids: changeJson ? JSON.parse(changeJson) : [],
      settlement_id: settlementId,
    })
    queueEvent(
      'PAYMENT_DEBITED',
      provider === 'SNSX_BANK' ? 'SNSX_BANK_APP' : 'NADI_PAY_APP',
      {
        intent_ref: row.intent_ref,
        payment_id: paymentId,
        payer_transaction_id: payerTxnId,
        merchant_name: merchantName,
        amount_paise: Number(row.amount_paise),
        rail_ref: railRef,
        receipt_ref: receiptRef,
      },
    )
    queueEvent('PAYER_TRANSACTION_RECORDED', 'SNSX_FIN_SYSTEM', {
      payer_transaction_id: payerTxnId,
      payment_id: paymentId,
      payer_phone_masked: `••••${String(row.payer_phone).slice(-4)}`,
      merchant_name: merchantName,
      amount_paise: Number(row.amount_paise),
      receipt_ref: receiptRef,
    })
    queueEvent('COLLECTION_RECEIVED', 'SNSX_FIN_SYSTEM', {
      payment_id: paymentId,
      merchant_id: link.merchant_id,
      merchant_name: merchantName,
      amount_paise: Number(row.amount_paise),
      mode: row.mode,
      settlement_id: settlementId,
    })
    appendAudit(row.payer_user_id || row.payer_phone, 'gateway_checkout_settled', paymentId, {
      intent_ref: row.intent_ref,
      link_id: link.id,
      payer_transaction_id: payerTxnId,
      merchant_name: merchantName,
      amount_paise: Number(row.amount_paise),
      mode: row.mode,
      notes_used: notesUsed,
    })
    return checkoutView(one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', row.id))
  })
}

function markFailed(row: any, reason: string) {
  if (TERMINAL_STATES.has(row.state)) return checkoutView(row)
  run(
    "UPDATE gateway_checkout_intents SET state = 'FAILED', remote_state = 'FAILED', last_error = ?, updated_at = ? WHERE id = ?",
    reason.slice(0, 280),
    Date.now(),
    row.id,
  )
  appendAudit(row.payer_user_id || row.payer_phone, 'gateway_checkout_failed', row.id, { reason: reason.slice(0, 280) })
  return checkoutView(one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', row.id))
}

/**
 * Create (or resume) a hosted checkout intent. The raw idempotency key comes
 * from the browser; it is scoped to the payer phone, link and mode so another
 * payer can never replay someone else's payment.
 */
export async function createCheckoutIntent(input: any) {
  if (killSwitchOn()) throw new AppError('all payment rails disabled by kill switch', 503, 'RAILS_DISABLED')
  const slug = String(input?.slug || '')
  if (!slug) throw new AppError('slug is required')
  const digits = validPhone(input?.phone)
  const mode = validMode(input?.mode)
  const rawKey = String(input?.idempotency_key || '').trim()
  if (!rawKey || rawKey.length < 8 || rawKey.length > 128) {
    throw new AppError('a valid idempotency_key (8–128 characters) is required')
  }
  const idempotencyKey = `${digits}:${slug}:${mode}:${rawKey.replace(/[^A-Za-z0-9_-]/g, '')}`
  const existing = one<any>('SELECT * FROM gateway_checkout_intents WHERE idempotency_key = ?', idempotencyKey)
  if (existing) return refreshCheckoutIntent(existing.id, existing.polling_token)

  // Replays resume above; a new intent always needs receipt details.
  const payerName = validPayerName(input?.payer_name ?? input?.payerName)
  const payerEmail = validPayerEmail(input?.payer_email ?? input?.payerEmail)
  const link = loadOpenLink(slug)
  const merchant = one<any>('SELECT name, business_name FROM gateway_users WHERE id = ?', link.merchant_id)
  const merchantName = merchant?.business_name || merchant?.name || 'Amanat merchant'
  const registeredUser = userForPhone(digits)
  assertPayerAllowed(link, digits, registeredUser)
  const amountPaise = Number(link.amount_paise)
  // SNSX Bank netbanking never uses notes. Nadi direct payment requires them.
  // QR may be paid by notes entered here or by scanning the live intent QR in
  // the Nadi app, so note IDs are optional for QR.
  const notes = mode === 'NADI_PAY' ? validNoteIds(input?.note_ids) : validNoteIdsOrEmpty(input?.note_ids)
  if (notes.length && amountPaise % 10_000 !== 0) {
    throw new AppError(
      'Nadi digital notes are issued in ₹100 denominations. Use SNSX Bank netbanking for amounts that are not whole ₹100 steps.',
      400,
      'NOTES_AMOUNT_UNSUPPORTED',
    )
  }

  const intentRef = 'ci_' + randomUUID()
  const id = 'gci_' + randomUUID()
  const pollingToken = randomBytes(24).toString('hex')
  const createdAt = Date.now()
  const expiresAt = link.expires_at ? Number(link.expires_at) : createdAt + 24 * 3_600_000
  const meta = { payer_role: registeredUser?.role || 'guest', link_slug: slug, merchant_name: merchantName }
  transaction(() => {
    run(
      `INSERT INTO gateway_checkout_intents(id, intent_ref, slug, link_id, merchant_id, payer_user_id, payer_phone,
        payer_name, payer_email, amount_paise, mode, state, polling_token, idempotency_key, note_ids_json, meta_json,
        created_at, updated_at, expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,'PENDING_APPROVAL',?,?,?,?,?,?,?)`,
      id,
      intentRef,
      slug,
      link.id,
      link.merchant_id,
      registeredUser?.id || null,
      digits,
      payerName,
      payerEmail,
      amountPaise,
      mode,
      pollingToken,
      idempotencyKey,
      notes.length ? canonical(notes) : null,
      canonical(meta),
      createdAt,
      createdAt,
      expiresAt,
    )
    appendAudit(registeredUser?.id || digits, 'gateway_checkout_created', id, {
      intent_ref: intentRef,
      slug,
      merchant_name: merchantName,
      amount_paise: amountPaise,
      mode,
      guest: !registeredUser,
    })
  })

  let row = one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', id)!
  try {
    if (notes.length) {
      const spin = String(input?.spin || '').trim()
      if (spin) {
        const verified = await nadiVerifySpin({ phone: digits, spin })
        if (!verified?.ok) throw new AppError('the sPIN was not accepted', 403, 'SPIN_INVALID')
      }
      const remote = await nadiPayWithNotes({
        intentRef,
        phone: digits,
        amountPaise,
        noteIds: notes,
        idempotencyKey: row.idempotency_key,
        mode,
        payerName,
        payerEmail,
        merchantName,
      })
      run(
        `UPDATE gateway_checkout_intents
         SET remote_state = ?, change_note_ids_json = ?, receipt_ref = ?, approval_ref = ?, updated_at = ?, last_error = NULL
         WHERE id = ?`,
        remote.state || 'PAID',
        remote.changeNoteIds?.length ? canonical(remote.changeNoteIds) : canonical([]),
        remote.receiptRef || null,
        remote.approvalRef || null,
        Date.now(),
        id,
      )
      row = one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', id)!
    } else {
      // Netbanking starts with sPIN; QR starts in the Nadi app and needs no
      // web-side sPIN. The banking PIN is only ever entered in that app.
      if (mode === 'SNSX_BANK') {
        const spin = String(input?.spin || '').trim()
        if (!/^[0-9]{4,8}$/.test(spin)) {
          throw new AppError('enter your 4–8 digit SNSX Bank sPIN to start netbanking', 400, 'SPIN_REQUIRED')
        }
        const verified = await nadiVerifySpin({ phone: digits, spin })
        if (!verified?.ok) throw new AppError('the sPIN was not accepted', 403, 'SPIN_INVALID')
      }
      const remote = await nadiCreatePaymentIntent({
        intentRef,
        phone: digits,
        amountPaise,
        mode,
        payerName,
        payerEmail,
        merchantName,
      })
      run(
        `UPDATE gateway_checkout_intents
         SET remote_state = ?, approval_ref = ?, receipt_ref = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
        remote.state || 'PENDING_APPROVAL',
        remote.approvalRef || null,
        remote.receiptRef || null,
        Date.now(),
        id,
      )
      row = one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', id)!
    }
  } catch (error) {
    const appError = integrationFailure(error)
    const message =
      appError.code === 'SPIN_INVALID' || appError.code === 'SPIN_REQUIRED'
        ? appError.message
        : `Payment could not be started: ${appError.message}. Your checkout was saved; retry with the same details.`
    if (appError.code === 'SPIN_INVALID' || appError.code === 'SPIN_REQUIRED') {
      run('DELETE FROM gateway_checkout_intents WHERE id = ?', id)
      throw appError
    }
    run('UPDATE gateway_checkout_intents SET last_error = ?, updated_at = ? WHERE id = ?', message.slice(0, 280), Date.now(), id)
    throw new AppError(message, appError.status, appError.code)
  }
  row = one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', id)!
  if (row.remote_state === 'PAID' || row.remote_state === 'SETTLED') return settleIntent(row, { state: row.remote_state })
  if (row.remote_state === 'FAILED' || row.remote_state === 'REJECTED') return markFailed(row, remoteReason(row))
  return checkoutView(row)
}

function remoteReason(row: any) {
  return row.last_error || 'The payment was rejected in the SNSX Bank / Nadi app.'
}

/** Poll Nadi for the app decision. A web caller can only read state, never accept. */
export async function refreshCheckoutIntent(id: string, token: string) {
  const row = loadIntent(id, token)
  if (TERMINAL_STATES.has(row.state)) return checkoutView(row)
  try {
    const remote = await nadiGetPaymentIntent(row.intent_ref)
    const state = String(remote.state || 'PENDING_APPROVAL').toUpperCase()
    run(
      'UPDATE gateway_checkout_intents SET remote_state = ?, approval_ref = COALESCE(?, approval_ref), receipt_ref = COALESCE(?, receipt_ref), last_error = NULL, updated_at = ? WHERE id = ?',
      state,
      remote.approvalRef || null,
      remote.receiptRef || null,
      Date.now(),
      row.id,
    )
    const current = one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', row.id)!
    if (state === 'PAID' || state === 'SETTLED' || state === 'APPROVED') {
      return settleIntent(current, { ...remote, state })
    }
    if (state === 'FAILED' || state === 'REJECTED' || state === 'CANCELLED') {
      return markFailed(current, remote.reason || 'The payment was rejected in the app.')
    }
    return checkoutView(current)
  } catch (error) {
    const appError = integrationFailure(error)
    run(
      'UPDATE gateway_checkout_intents SET last_error = ?, updated_at = ? WHERE id = ?',
      appError.message.slice(0, 280),
      Date.now(),
      row.id,
    )
    return checkoutView(one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', row.id))
  }
}

/** Render a live checkout QR only to a caller holding that intent's token. */
export function checkoutQrPayload(id: string, token: string) {
  const row = loadIntent(id, token)
  const link = one<any>('SELECT * FROM payment_links WHERE id = ?', row.link_id)
  if (!link) throw new AppError('payment link not found', 404, 'NOT_FOUND')
  return linkQrPayload(link, row.intent_ref)
}

export function cancelCheckoutIntent(id: string, token: string) {
  const row = loadIntent(id, token)
  if (TERMINAL_STATES.has(row.state)) return checkoutView(row)
  run(
    "UPDATE gateway_checkout_intents SET state = 'CANCELLED', remote_state = 'CANCELLED', updated_at = ? WHERE id = ?",
    Date.now(),
    id,
  )
  appendAudit(row.payer_user_id || row.payer_phone, 'gateway_checkout_cancelled', id, { intent_ref: row.intent_ref })
  return checkoutView(one<any>('SELECT * FROM gateway_checkout_intents WHERE id = ?', id))
}

/** Operator read-only view for full tracking. Never exposes polling tokens. */
export function checkoutIntentsAdmin() {
  return many<any>('SELECT * FROM gateway_checkout_intents ORDER BY created_at DESC LIMIT 300').map((row) => ({
    intentRef: row.intent_ref,
    slug: row.slug,
    state: row.state,
    mode: row.mode,
    amountPaise: Number(row.amount_paise),
    payerPhone: `••••${row.payer_phone.slice(-4)}`,
    payerName: row.payer_name,
    merchantId: row.merchant_id,
    receiptRef: row.receipt_ref || null,
    paymentId: row.payment_id || null,
    changeNoteIds: row.change_note_ids_json ? JSON.parse(row.change_note_ids_json) : [],
    remoteState: row.remote_state || null,
    lastError: row.last_error || null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }))
}
