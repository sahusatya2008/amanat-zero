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
`)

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
