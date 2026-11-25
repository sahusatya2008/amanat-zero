import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

const dataDir = path.join(process.cwd(), 'data')
mkdirSync(dataDir, { recursive: true })

export const db = new DatabaseSync(path.join(dataDir, 'amanat.db'))

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS principals (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    public_key TEXT NOT NULL,
    key_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mandates (
    id TEXT PRIMARY KEY,
    payer_id TEXT NOT NULL,
    agent_id TEXT,
    parent_id TEXT,
    canonical_json TEXT NOT NULL,
    signature TEXT NOT NULL,
    state TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mandate_usage (
    mandate_id TEXT NOT NULL,
    nonce TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    charge_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (mandate_id, nonce)
  );

  CREATE TABLE IF NOT EXISTS revocations (
    id TEXT PRIMARY KEY,
    mandate_id TEXT NOT NULL,
    signature TEXT NOT NULL,
    nonce TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS attestors (
    id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL,
    trust_domain TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE'
  );

  CREATE TABLE IF NOT EXISTS attestations (
    id TEXT PRIMARY KEY,
    attestor_id TEXT NOT NULL,
    claim_type TEXT NOT NULL,
    subject_ref TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    signature TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS charges (
    id TEXT PRIMARY KEY,
    mandate_id TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    fee_paise INTEGER NOT NULL,
    payee TEXT NOT NULL,
    rail TEXT NOT NULL,
    invoice_hash TEXT,
    state TEXT NOT NULL,
    reason TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    caller_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS escrow_locks (
    id TEXT PRIMARY KEY,
    mandate_id TEXT NOT NULL,
    charge_id TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    rail TEXT NOT NULL,
    partner_ref TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settlements (
    id TEXT PRIMARY KEY,
    lock_id TEXT NOT NULL,
    charge_id TEXT NOT NULL,
    rail_ref TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    fee_paise INTEGER NOT NULL,
    state TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS receipts (
    id TEXT PRIMARY KEY,
    settlement_id TEXT NOT NULL,
    payer_id TEXT NOT NULL,
    payee TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    fee_paise INTEGER NOT NULL,
    rail TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    signature TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS disclosures (
    id TEXT PRIMARY KEY,
    receipt_id TEXT NOT NULL,
    holder TEXT NOT NULL,
    commitment_root TEXT NOT NULL,
    revealed_json TEXT NOT NULL,
    signature TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS consent_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    meta_json TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS upi_emandates (
    id TEXT PRIMARY KEY,
    mandate_id TEXT NOT NULL,
    partner_ref TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL,
    amount_cap_paise INTEGER NOT NULL,
    valid_until INTEGER NOT NULL,
    frequency TEXT NOT NULL,
    payee_scope_json TEXT NOT NULL,
    sequence_num INTEGER NOT NULL DEFAULT 1,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    peak_hour_policy TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS webhook_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    signer TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    signature TEXT NOT NULL,
    decision TEXT,
    received_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS disputes (
    id TEXT PRIMARY KEY,
    settlement_id TEXT NOT NULL,
    opened_by TEXT NOT NULL,
    reason TEXT NOT NULL,
    evidence_hash TEXT NOT NULL,
    state TEXT NOT NULL,
    decision TEXT,
    decided_by TEXT,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS reconciliation_reports (
    id TEXT PRIMARY KEY,
    period TEXT NOT NULL UNIQUE,
    expected_count INTEGER NOT NULL,
    actual_count INTEGER NOT NULL,
    breaks_json TEXT NOT NULL,
    report_hash TEXT NOT NULL,
    signature TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS privacy_notices (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    text TEXT NOT NULL,
    purposes_json TEXT NOT NULL,
    retention_days INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS privacy_consents (
    id TEXT PRIMARY KEY,
    principal_id TEXT NOT NULL,
    notice_id TEXT NOT NULL,
    purposes_json TEXT NOT NULL,
    state TEXT NOT NULL,
    consented_at INTEGER NOT NULL,
    withdrawn_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS rights_requests (
    id TEXT PRIMARY KEY,
    principal_id TEXT NOT NULL,
    request_type TEXT NOT NULL,
    details_json TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    closed_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS gateway_users (
    id TEXT PRIMARY KEY,
    phone TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    email TEXT,
    role TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS external_identities (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    phone TEXT NOT NULL,
    account_ref TEXT NOT NULL,
    holder_name TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ACTIVE',
    UNIQUE(provider, phone)
  );

  CREATE TABLE IF NOT EXISTS user_connections (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ACTIVE',
    connected_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gateway_wallets (
    user_id TEXT PRIMARY KEY,
    balance_paise INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gateway_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    delta_paise INTEGER NOT NULL,
    reason TEXT NOT NULL,
    ref_type TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS payment_links (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    merchant_id TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    product_name TEXT NOT NULL,
    description TEXT,
    photo_name TEXT,
    photo_mime TEXT,
    photo_data BLOB,
    settlement_provider TEXT NOT NULL,
    conditions_json TEXT NOT NULL,
    state TEXT NOT NULL,
    signature TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS gateway_payments (
    id TEXT PRIMARY KEY,
    link_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    payer_id TEXT NOT NULL,
    merchant_id TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    platform_fee_paise INTEGER NOT NULL,
    provider TEXT NOT NULL,
    account_ref TEXT,
    state TEXT NOT NULL,
    rail_ref TEXT NOT NULL,
    signature TEXT NOT NULL,
    idempotency_key TEXT,
    created_at INTEGER NOT NULL,
    settled_at INTEGER
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_gateway_payments_idem
    ON gateway_payments(idempotency_key) WHERE idempotency_key IS NOT NULL;

  CREATE TABLE IF NOT EXISTS gateway_settlements (
    id TEXT PRIMARY KEY,
    payment_id TEXT NOT NULL,
    merchant_id TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    provider TEXT NOT NULL,
    account_ref TEXT,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gateway_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    target_app TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'QUEUED',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gateway_products (
    id TEXT PRIMARY KEY,
    merchant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    amount_paise INTEGER NOT NULL,
    photo_name TEXT,
    photo_mime TEXT,
    photo_data BLOB,
    state TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gateway_customers (
    id TEXT PRIMARY KEY,
    merchant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    notes TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gateway_payouts (
    id TEXT PRIMARY KEY,
    merchant_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    state TEXT NOT NULL,
    rail_ref TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gateway_api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    label TEXT NOT NULL,
    key_id TEXT NOT NULL UNIQUE,
    secret_hash TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS gateway_webhooks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events_json TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gateway_webhook_deliveries (
    id TEXT PRIMARY KEY,
    webhook_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    signature TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`)

/**
 * Forward-only, additive migrations. Existing sandbox databases keep working;
 * no column is ever dropped or rewritten.
 */
function hasColumn(table: string, column: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some((row) => row.name === column)
}

export function ensureColumn(table: string, column: string, ddl: string) {
  if (!hasColumn(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`)
}

ensureColumn('external_identities', 'source', "TEXT NOT NULL DEFAULT 'SEED'")
ensureColumn('external_identities', 'created_by', 'TEXT')
ensureColumn('external_identities', 'verified', 'INTEGER NOT NULL DEFAULT 1')
ensureColumn('gateway_users', 'business_name', 'TEXT')
ensureColumn('gateway_users', 'kyc_state', "TEXT NOT NULL DEFAULT 'SANDBOX_VERIFIED'")
ensureColumn('payment_links', 'customer_id', 'TEXT')
ensureColumn('payment_links', 'product_id', 'TEXT')
ensureColumn('gateway_payments', 'customer_id', 'TEXT')

export function one<T = any>(sql: string, ...params: any[]): T | null {
  const row = db.prepare(sql).get(...params) as any
  return row ? ({ ...row } as T) : null
}

export function many<T = any>(sql: string, ...params: any[]): T[] {
  return (db.prepare(sql).all(...params) as any[]).map((row) => ({ ...row }))
}

export function run(sql: string, ...params: any[]) {
  return db.prepare(sql).run(...params)
}

/** Synchronous SQLite transaction; rolls back on any thrown error. */
export function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
