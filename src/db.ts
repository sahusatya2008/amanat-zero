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
    state TEXT NOT NULL DEFAULT 'ACTIVE'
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

  /* Guest checkout keeps a payer-side receipt record even without an Amanat
     dashboard account. The merchant side remains gateway_payments/settlements. */
  CREATE TABLE IF NOT EXISTS gateway_payer_transactions (
    id TEXT PRIMARY KEY,
    payer_id TEXT NOT NULL,
    payer_phone TEXT NOT NULL,
    payer_name TEXT,
    payer_email TEXT,
    payment_id TEXT NOT NULL,
    intent_ref TEXT,
    link_id TEXT,
    slug TEXT,
    merchant_id TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    provider TEXT NOT NULL,
    payment_mode TEXT,
    state TEXT NOT NULL,
    receipt_ref TEXT,
    rail_ref TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_payer_txn_phone
    ON gateway_payer_transactions(payer_phone, created_at);
  CREATE INDEX IF NOT EXISTS idx_payer_txn_payment
    ON gateway_payer_transactions(payment_id);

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

  CREATE TABLE IF NOT EXISTS gateway_connection_requests (
    id TEXT PRIMARY KEY,
    request_ref TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    phone TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT,
    requested_at INTEGER NOT NULL,
    decided_at INTEGER,
    decided_by TEXT,
    decision_reason TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_conn_requests_user
    ON gateway_connection_requests(user_id, provider, status);
  CREATE INDEX IF NOT EXISTS idx_conn_requests_external
    ON gateway_connection_requests(external_id, status);

  /*
   * Hosted-checkout payment intents. A guest payer is identified only by the
   * phone whose SNSX / Nadi account must authorise the payment; no Amanat
   * dashboard session, account token or web approval is created for them.
   */
  CREATE TABLE IF NOT EXISTS gateway_checkout_intents (
    id TEXT PRIMARY KEY,
    intent_ref TEXT NOT NULL UNIQUE,
    slug TEXT NOT NULL,
    link_id TEXT NOT NULL,
    merchant_id TEXT NOT NULL,
    payer_user_id TEXT,
    payer_phone TEXT NOT NULL,
    payer_name TEXT NOT NULL,
    payer_email TEXT,
    amount_paise INTEGER NOT NULL,
    mode TEXT NOT NULL,
    state TEXT NOT NULL,
    polling_token TEXT NOT NULL UNIQUE,
    idempotency_key TEXT NOT NULL UNIQUE,
    note_ids_json TEXT,
    change_note_ids_json TEXT,
    approval_ref TEXT,
    receipt_ref TEXT,
    rail_ref TEXT,
    payment_id TEXT,
    remote_state TEXT,
    last_error TEXT,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    approved_at INTEGER,
    paid_at INTEGER,
    settled_at INTEGER,
    expires_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_checkout_intent_link
    ON gateway_checkout_intents(link_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_checkout_intent_payer
    ON gateway_checkout_intents(payer_phone, created_at);
  CREATE INDEX IF NOT EXISTS idx_checkout_intent_state
    ON gateway_checkout_intents(state, updated_at);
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
ensureColumn('external_identities', 'pin_hash', 'TEXT')
ensureColumn('external_identities', 'pin_salt', 'TEXT')
ensureColumn('external_identities', 'partner_token', 'TEXT')
ensureColumn('external_identities', 'partner_registered_at', 'INTEGER')
ensureColumn('external_identities', 'last_login_at', 'INTEGER')
ensureColumn('external_identities', 'opening_balance_paise', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('gateway_users', 'business_name', 'TEXT')
ensureColumn('gateway_users', 'kyc_state', "TEXT NOT NULL DEFAULT 'SANDBOX_VERIFIED'")
ensureColumn('payment_links', 'customer_id', 'TEXT')
ensureColumn('payment_links', 'product_id', 'TEXT')
ensureColumn('payment_links', 'settlement_external_id', 'TEXT')
ensureColumn('payment_links', 'settlement_connection_id', 'TEXT')
ensureColumn('payment_links', 'settlement_account_ref', 'TEXT')
ensureColumn('payment_links', 'settlement_holder_name', 'TEXT')
ensureColumn('gateway_payments', 'customer_id', 'TEXT')
ensureColumn('gateway_payments', 'payer_connection_id', 'TEXT')
ensureColumn('gateway_payments', 'payer_external_id', 'TEXT')
ensureColumn('gateway_payments', 'merchant_connection_id', 'TEXT')
ensureColumn('gateway_payments', 'merchant_external_id', 'TEXT')
ensureColumn('gateway_payments', 'settlement_account_ref', 'TEXT')
ensureColumn('gateway_settlements', 'connection_id', 'TEXT')
ensureColumn('gateway_settlements', 'external_id', 'TEXT')
ensureColumn('gateway_payouts', 'external_id', 'TEXT')
ensureColumn('gateway_payouts', 'account_ref', 'TEXT')
ensureColumn('gateway_events', 'external_id', 'TEXT')
ensureColumn('user_connections', 'request_id', 'TEXT')
ensureColumn('user_connections', 'accepted_at', 'INTEGER')
ensureColumn('external_identities', 'remote_account_id', 'TEXT')
ensureColumn('external_identities', 'remote_user_id', 'TEXT')
ensureColumn('external_identities', 'remote_metadata_json', 'TEXT')
ensureColumn('gateway_connection_requests', 'remote_request_id', 'TEXT')
ensureColumn('gateway_connection_requests', 'channel', "TEXT NOT NULL DEFAULT 'PARTNER_WEB'")
ensureColumn('gateway_payments', 'payer_name', 'TEXT')
ensureColumn('gateway_payments', 'payment_mode', "TEXT NOT NULL DEFAULT 'ACCOUNT_CONNECTION'")
ensureColumn('gateway_payments', 'intent_ref', 'TEXT')
ensureColumn('gateway_payments', 'change_note_ids_json', 'TEXT')
ensureColumn('gateway_payments', 'receipt_ref', 'TEXT')
ensureColumn('gateway_payments', 'payer_email', 'TEXT')
ensureColumn('gateway_payments', 'payer_phone', 'TEXT')
ensureColumn('gateway_checkout_intents', 'payer_email', 'TEXT')

/**
 * A registered phone can own several real SNSX Bank accounts (Nadi allows up
 * to three). The original table had UNIQUE(provider, phone), which cannot
 * represent that. Rebuild exactly once when that legacy constraint is found.
 * Partner-web rows keep a partial unique index so their old behaviour is
 * unchanged; Nadi-sourced rows are keyed by their remote account id.
 */
function hasLegacyIdentityPhoneConstraint() {
  const indexes = db.prepare('PRAGMA index_list(external_identities)').all() as any[]
  for (const index of indexes) {
    if (!index.unique || index.partial) continue
    const name = String(index.name).replace(/'/g, "''")
    const columns = db.prepare(`PRAGMA index_info('${name}')`).all() as any[]
    const names = columns.sort((a, b) => a.seqno - b.seqno).map((column) => column.name)
    if (names.length === 2 && names[0] === 'provider' && names[1] === 'phone') return true
  }
  return false
}

const multiAccountMigration = one<{ value: string }>(
  "SELECT value FROM meta WHERE key = 'gateway_multi_account_identities_v1'",
)
if (!multiAccountMigration) {
  if (hasLegacyIdentityPhoneConstraint()) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`
        CREATE TABLE external_identities_multi_v1 (
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          phone TEXT NOT NULL,
          account_ref TEXT NOT NULL,
          holder_name TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'ACTIVE',
          source TEXT NOT NULL DEFAULT 'SEED',
          created_by TEXT,
          verified INTEGER NOT NULL DEFAULT 1,
          pin_hash TEXT,
          pin_salt TEXT,
          partner_token TEXT,
          partner_registered_at INTEGER,
          last_login_at INTEGER,
          opening_balance_paise INTEGER NOT NULL DEFAULT 0,
          remote_account_id TEXT,
          remote_user_id TEXT,
          remote_metadata_json TEXT
        );
        INSERT INTO external_identities_multi_v1
          (id, provider, phone, account_ref, holder_name, state, source, created_by, verified,
           pin_hash, pin_salt, partner_token, partner_registered_at, last_login_at,
           opening_balance_paise, remote_account_id, remote_user_id, remote_metadata_json)
        SELECT id, provider, phone, account_ref, holder_name, state, source, created_by, verified,
           pin_hash, pin_salt, partner_token, partner_registered_at, last_login_at,
           opening_balance_paise, remote_account_id, remote_user_id, remote_metadata_json
        FROM external_identities;
        DROP TABLE external_identities;
        ALTER TABLE external_identities_multi_v1 RENAME TO external_identities;
      `)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_external_partner_phone
      ON external_identities(provider, phone) WHERE source = 'PARTNER';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_external_remote_account
      ON external_identities(provider, remote_account_id) WHERE remote_account_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_external_phone_state ON external_identities(phone, state);
    CREATE INDEX IF NOT EXISTS idx_external_provider_state ON external_identities(provider, state);
  `)
  run("INSERT INTO meta(key, value) VALUES('gateway_multi_account_identities_v1', ?)", String(Date.now()))
}

/**
 * One-time strict-identity migration.
 *
 * The old gateway let anybody type any phone and auto-created a "sandbox
 * identity". That is exactly the behaviour this rebuild removes. Existing
 * self-declared and seed rows are archived, and their connections are closed.
 * From here on, partner accounts exist only through partner-app onboarding and
 * are visible only to an Amanat user with the same registered phone.
 */
const strictIdentityMigration = one<{ value: string }>(
  "SELECT value FROM meta WHERE key = 'gateway_strict_identity_v1'",
)
if (!strictIdentityMigration) {
  db.exec(`
    UPDATE user_connections SET state = 'DISCONNECTED'
      WHERE external_id IN (SELECT id FROM external_identities WHERE source IN ('SEED','SELF_DECLARED'));
    UPDATE gateway_connection_requests
      SET status = 'CANCELLED',
          decided_at = CAST(strftime('%s','now') AS INTEGER) * 1000,
          decision_reason = 'strict identity migration'
      WHERE status = 'PENDING'
        AND external_id IN (SELECT id FROM external_identities WHERE source IN ('SEED','SELF_DECLARED'));
    UPDATE external_identities SET state = 'ARCHIVED'
      WHERE source IN ('SEED','SELF_DECLARED');
  `)
  run("INSERT INTO meta(key, value) VALUES('gateway_strict_identity_v1', ?)", String(Date.now()))
}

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
