import { randomUUID } from 'node:crypto'
import { canonical, DOMAIN, hashId, sha256 } from './crypto.ts'
import { appendAudit, AppError, getReceipt, signAsServer, verifyAsServer } from './core.ts'
import { many, one, run } from './db.ts'

type ProofStep = { side: 'L' | 'R'; hash: string }

function leafHash(key: string, value: any): string {
  return sha256(key + ':' + canonical(value))
}

function pairHash(left: string, right: string): string {
  return sha256(left + right)
}

function levelsFor(fields: Record<string, any>): string[][] {
  const keys = Object.keys(fields).sort()
  let level = keys.map((key) => leafHash(key, fields[key]))
  const levels = [level]
  while (level.length > 1) {
    const next: string[] = []
    for (let i = 0; i < level.length; i += 2) {
      next.push(pairHash(level[i], level[i + 1] ?? level[i]))
    }
    levels.push(next)
    level = next
  }
  return levels
}

function rootOf(fields: Record<string, any>): string {
  const levels = levelsFor(fields)
  return levels[levels.length - 1]?.[0] ?? sha256('AMANAT-EMPTY-COMMITMENT')
}

function proofFor(index: number, levels: string[][]): ProofStep[] {
  const proof: ProofStep[] = []
  let cursor = index
  for (let levelIndex = 0; levelIndex < levels.length - 1; levelIndex++) {
    const level = levels[levelIndex]
    const isLeft = cursor % 2 === 0
    const siblingIndex = isLeft ? cursor + 1 : cursor - 1
    const sibling = level[siblingIndex] ?? level[cursor]
    proof.push({ side: isLeft ? 'R' : 'L', hash: sibling })
    cursor = Math.floor(cursor / 2)
  }
  return proof
}

function rootFromProof(leaf: string, proof: ProofStep[]): string {
  let hash = leaf
  for (const step of proof) {
    hash = step.side === 'R' ? pairHash(hash, step.hash) : pairHash(step.hash, hash)
  }
  return hash
}

/** Creates a signed, selectively disclosable proof from a receipt. */
export function createDisclosure(receiptId: string, reveal: string[], holder: string) {
  const receipt = getReceipt(receiptId)
  const fields = receipt.fields
  const keys = Object.keys(fields).sort()
  const unknown = (reveal ?? []).filter((key) => !keys.includes(key))
  if (unknown.length) throw new AppError(`unknown receipt fields: ${unknown.join(', ')}`)
  if (!holder) throw new AppError('holder is required')

  const levels = levelsFor(fields)
  const commitmentRoot = levels[levels.length - 1]?.[0] ?? sha256('AMANAT-EMPTY-COMMITMENT')
  const revealed: Record<string, any> = {}
  for (const key of reveal ?? []) {
    const index = keys.indexOf(key)
    revealed[key] = { value: fields[key], proof: proofFor(index, levels) }
  }

  const statement = {
    v: 1,
    kind: 'amanat-disclosure',
    receipt_id: receiptId,
    holder,
    commitment_root: commitmentRoot,
    revealed,
    nonce: randomUUID(),
    created_at: Date.now(),
  }
  const id = hashId(DOMAIN.disclosure, statement)
  const sig = signAsServer(DOMAIN.disclosure, statement)
  run(
    'INSERT INTO disclosures(id, receipt_id, holder, commitment_root, revealed_json, signature, created_at) VALUES(?,?,?,?,?,?,?)',
    id,
    receiptId,
    holder,
    commitmentRoot,
    canonical(statement),
    sig,
    statement.created_at,
  )
  appendAudit(holder, 'disclosure_created', id, { receipt_id: receiptId, revealed: reveal ?? [] })
  return { id, ...statement, sig }
}

/** Verifies the platform signature, each Merkle path, and binding to the receipt. */
export function verifyDisclosure(id: string) {
  const row = one<any>('SELECT * FROM disclosures WHERE id = ?', id)
  if (!row) throw new AppError('disclosure not found', 404)
  const statement = JSON.parse(row.revealed_json)
  const signatureOk = verifyAsServer(DOMAIN.disclosure, statement, row.signature)
  const proofOk = Object.entries(statement.revealed as Record<string, any>).every(
    ([key, entry]) => rootFromProof(leafHash(key, entry.value), entry.proof) === statement.commitment_root,
  )
  const receipt = getReceipt(statement.receipt_id)
  const receiptBound = rootOf(receipt.fields) === statement.commitment_root
  return {
    ok: signatureOk && proofOk && receiptBound,
    id,
    receipt_id: statement.receipt_id,
    holder: statement.holder,
    revealed: Object.fromEntries(
      Object.entries(statement.revealed as Record<string, any>).map(([key, entry]) => [key, entry.value]),
    ),
    fields: { signature_ok: signatureOk, merkle_paths_ok: proofOk, receipt_bound: receiptBound },
  }
}

export function listDisclosures() {
  return many<any>('SELECT id, receipt_id, holder, commitment_root, created_at FROM disclosures ORDER BY created_at DESC LIMIT 200')
}
