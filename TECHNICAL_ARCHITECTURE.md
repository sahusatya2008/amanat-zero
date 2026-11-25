# Amanat — technical architecture

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**
>
> Status: **design document; implemented as a complete sandbox/reference system.**
> See [`SYSTEM_STATUS.md`](SYSTEM_STATUS.md). No real money.

---

## 1. Design principles

1. **Authorization before money.** The mandate service is the authority; rail adapters are dumb executors.
2. **The platform never holds funds.** Only a regulated partner holds escrow.
3. **Every rule is machine-checkable.** Conditions are evaluated from signed attestations, not prose.
4. **Every decision is replayable.** Canonical payloads, signatures, consent events and audit events make a decision reconstructible.
5. **Adapters are replaceable.** Sandbox, bank and UPI adapters share one interface.
6. **Isolation is structural.** Separate ports, DB, keys and repo from every other project.

---

## 2. System context

```mermaid
flowchart LR
  P[Payer app / SDK] -->|signs mandate| API[Amanat API]
  A[AI agent] -->|child mandate| API
  M[Merchant / payee] -->|charge attempt| API
  T[Attestors<br/>delivery · invoice · IoT · arbiter] -->|signed attestations| API
  API --> MS[Mandate service]
  API --> CS[Consent ledger]
  API --> AE[Attestation engine]
  API --> ES[Escrow adapter]
  API --> SS[Settlement adapter]
  API --> RS[Receipt vault]
  API --> AL[Audit log]
  ES --> BP[Partner bank / PA escrow]
  SS --> UPI[UPI / IMPS / partner rails]
  O[Operator console] --> API
  R[Auditor / regulator] -->|read-only| AL
```

---

## 3. Services

| Service | Responsibility | Hard rule |
| --- | --- | --- |
| **API gateway** | Auth, rate limits, canonical request parsing, trace ids | Every request gets a decision log |
| **Identity adapter** | Payer/payee identity, KYC status from partner | Platform never performs KYC itself |
| **Mandate service** | Create, verify, activate, suspend, revoke, delegate | Only valid signatures are accepted |
| **Consent ledger** | Append-only, hash-chained consent events | Append-only; no updates or deletes |
| **Attestation engine** | Verify attestor signatures, evaluate conditions | Missing/invalid attestation never releases funds |
| **Escrow adapter** | Lock, release, cancel via partner | No local money balance exists |
| **Settlement adapter** | Idempotent settlement using rail references | Exactly-once semantics |
| **Receipt vault** | Signed, user-owned receipts and disclosures | User is the data controller |
| **Audit log** | Tamper-evident record of all actions | Separate from consent ledger |
| **Operator console** | Read everything; dual-control overrides | No unilateral fund movement |

---

## 4. Data model (logical)

| Table / store | Key fields |
| --- | --- |
| `principals` | id, type, public_key_id, kyc_ref, status |
| `mandates` | id, payer_id, canonical_json, signature, parent_id, state, version, created_at |
| `mandate_usage` | mandate_id, attempt_id, amount_paise, cumulative_paise, nonce |
| `revocations` | id, mandate_id, signature, nonce, created_at |
| `attestors` | id, public_key_id, trust_domain, status |
| `attestations` | id, attestor_id, claim_type, subject_ref, signature, created_at |
| `escrow_locks` | id, mandate_id, attempt_id, amount, state, partner_ref |
| `settlements` | id, lock_id, rail_ref, state, idempotency_key |
| `receipts` | id, settlement_id, payer_id, canonical_json, signature |
| `consent_events` | id, mandate_id, event, actor, payload_hash, prev_hash, hash |
| `audit_events` | id, actor, action, target, meta_json, trace_id, prev_hash, hash |
| `disputes` | id, settlement_id, opened_by, evidence_bundle_hash, decision |

Both `consent_events` and `audit_events` are **hash-chained**: each record commits to the previous hash, so historical mutation breaks verification.

---

## 5. Cryptographic design

- **Signatures:** Ed25519 over **stable canonical JSON**. Field order is fixed by specification.
- **Key format:** SPKI base64; `key_id = sha256(publicKeyB64)[0..16]`.
- **Canonical payload:** amounts are integer paise; timestamps are integer milliseconds; all optional fields are explicit.
- **Mandate signature covers** every field except `id` and `sig`.
- **Attestation signature covers** claim type, subject reference, timestamp and attestor id.
- **Receipt signature covers** settlement id, amount, payer id, payee id and timestamp — never routing metadata.
- **Revocation signature covers** mandate id, nonce and timestamp.
- **Namespace separation:** domain prefixes such as `AMANAT-MANDATE-v1`, `AMANAT-ATTEST-v1` prevent cross-object signature reuse.
- **Production path:** payer keys in secure element/TEE; platform and escrow keys in HSM with rotation and revocation. Sandbox keys are generated locally and are non-production.

---

## 6. Public API surface (sandbox)

```text
Auth / identity
  POST /api/auth/otp · /api/auth/verify · /api/auth/logout
  GET  /api/me

Mandates
  POST /api/mandates                 create + sign
  GET  /api/mandates                 list
  GET  /api/mandates/:id             detail + chain
  POST /api/mandates/:id/suspend
  POST /api/mandates/:id/resume
  POST /api/mandates/:id/revoke      signed revocation
  POST /api/mandates/:id/children    child mandate

Payments
  POST /api/charges                  attempt under mandate
  GET  /api/charges/:id              decision + evidence
  POST /api/charges/:id/cancel

Attestations
  POST /api/attestations             attestor-signed claim
  GET  /api/attestations/:id

Escrow & settlement
  GET  /api/locks/:id
  POST /api/locks/:id/release
  POST /api/locks/:id/cancel
  GET  /api/settlements/:id

Receipts & consent
  GET  /api/receipts
  GET  /api/receipts/:id/verify
  GET  /api/consent-events?mandate=
  POST /api/receipts/:id/disclose

Operator
  POST /api/admin/login
  GET  /api/admin/overview
  GET  /api/admin/mandates · /charges · /locks · /attestations
  GET  /api/admin/consent-ledger · /audit
  GET  /api/admin/export/:type
  POST /api/admin/override           dual-control only
```

---

## 7. State machines

### Charge
```
RECEIVED ─validate──► VALIDATED ─conditions──► CONDITION_MET
                          │                       │
                          │                       ├──lock──► LOCKED ─settle──► SETTLED
                          │                       └──fail──► DECLINED
                          └──invalid──► REJECTED
```

### Escrow lock
```
CREATED ─► ACTIVE ─► RELEASED
              ├────► CANCELLED
              └────► DISPUTED ─arbitration─► RELEASED / REFUNDED
```

---

## 8. Security controls

| Threat | Control |
| --- | --- |
| Forged mandate | Ed25519 signature over canonical bytes; registered key required |
| Replay of a charge | Mandate-scoped nonce + idempotency key; used nonces stored |
| Exceeding authority | Server-side cap/scope/expiry intersection for parent and child |
| Stale authority after revocation | Signed revocation + adapter invalidation + short cache TTL |
| Fake attestation | Attestor key registry, signature verification, trust domain checks |
| Operator abuse | Read-only by default; dual-control override; every action audited |
| Double settlement | Idempotency key and unique rail reference constraint |
| Data leakage | Minimal PII, pseudonymous key ids, no Aadhaar/card storage |
| Platform compromise | No custody of funds; HSM keys in production; least privilege |
| Denial of service | Rate limits, payload caps, request tracing |

Residual risks: a compromised payer device, colluding attestors, and constrained devices that cannot enforce local checks. These are documented, not denied.

---

## 9. Deployment and isolation

- New folder: `~/Documents/amanat` — sibling of `payements`.
- Dedicated ports (to be assigned at build time; **not** `8000`).
- Dedicated database file inside `amanat/data/`.
- Dedicated secrets and keys; nothing shared with NADI / SNSX Bank.
- Dedicated Git repository, created only when explicitly requested.
- No DNS, tunnel, proxy or hosting changes for either project.
- No container or process named like the NADI container.

---

## 10. Build order for the sandbox

1. Canonical JSON + Ed25519 primitives and conformance tests
2. Mandate registry and lifecycle with consent/audit chains
3. Child mandates and revocation propagation
4. Attestation engine and condition evaluator
5. Sandbox escrow and settlement adapters with exactly-once behaviour
6. Receipt vault and verification
7. Operator console with full visibility
8. End-to-end journey tests for all seven MVP journeys in `PRODUCT_SPEC.md`

Phase 2 begins only after legal review and a partner agreement, never by assumption.

---

## 11. Amanat Zero rail adapters

The mandate engine is rail-agnostic. A `RailAdapter` interface has three methods:
`authorize(lock)`, `settle(lock)`, and `cancel(lock)`. Four sandbox adapters
implement it:

| Adapter | Sandbox behaviour | Real path |
| --- | --- | --- |
| `upi` | Instant simulated settlement, 0% fee, UPI-style reference | Bank/PSP UPI + Autopay |
| `card` | Simulated settlement, MDR shown explicitly, no PAN stored | Partner acquirer + tokenisation |
| `netbanking` | Simulated bank reference | Aggregator partner |
| `wallet` | Simulated PPI reference, deprioritised | PPI partner |

The API exposes `GET /api/rails` and accepts an optional `rail` field on charge
attempts (default `upi`). Fees are computed from adapter metadata and surfaced in
the receipt; the UPI adapter always reports `fee_paise: 0`.

No adapter may invent a bank reference as proof of real settlement; sandbox
references are prefixed `SANDBOX-` and are never accepted as production evidence.
