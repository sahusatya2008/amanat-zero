# Amanat — product specification

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**
>
> Status: **specification; implemented as a complete sandbox/reference system.**
> See [`SYSTEM_STATUS.md`](SYSTEM_STATUS.md). No real money.

---

## 1. Actors

| Actor | Description | Authority |
| --- | --- | --- |
| **Payer** | Individual or business that creates a mandate | Root authority; can create, suspend, revoke, delegate |
| **Payee** | Merchant, landlord, platform, agency or individual authorised to receive | Can attempt charges only within a mandate |
| **Agent** | AI or software actor holding a child mandate | Bounded, allow-listed, expiring authority |
| **Attestor** | Delivery partner, weighbridge, IoT gateway, invoice system, arbiter | Emits signed attestations used by conditions |
| **Escrow partner** | RBI-licensed bank / payment aggregator | Holds committed funds; releases on gateway instruction |
| **Operator** | Amanat administrator | Configures system; **cannot move user funds unilaterally** |
| **Auditor / regulator** | Read-only consumer of the consent ledger and audit trail | Verification only |

---

## 2. Core objects

| Object | Purpose |
| --- | --- |
| `Mandate` | Root signed authorization: scope, caps, expiry, conditions, version |
| `ChildMandate` | Narrower authority derived from a mandate, e.g. for an AI agent |
| `Revocation` | Signed event that disables a mandate or child mandate immediately |
| `Attestation` | Signed claim by an attestor, e.g. “delivery completed”, “invoice hash matched” |
| `EscrowLock` | Committed funds tied to a mandate and payment attempt |
| `Settlement` | Authoritative release or cancellation of a lock |
| `Receipt` | Signed, user-owned, selectively disclosable proof of settlement |
| `ConsentEvent` | Append-only record of consent creation, change, use and withdrawal |
| `AuditEvent` | Append-only record of every system action |

---

## 3. Mandate lifecycle

```
DRAFT ──sign──► ACTIVE ──suspend──► SUSPENDED ──resume──► ACTIVE
                  │                                       
                  ├──revoke──► REVOKED
                  ├──expiry──► EXPIRED
                  └──condition satisfied + settlement ──► PARTIALLY_USED / CLOSED
```

Rules:

- A revoked mandate can never be reactivated; a new version must be created.
- Revocation propagates to all child mandates and to partner adapters.
- Every state transition writes a `ConsentEvent` and an `AuditEvent`.
- Amount caps are monotonically non-increasing over the life of a mandate.

---

## 4. Primary journeys

### 4.1 Create a mandate
1. Payer authenticates; device key is verified.
2. Payer selects payee scope (specific payee, list, or category), caps, validity and conditions.
3. Client builds canonical JSON and signs it.
4. Gateway verifies signature, registers the mandate, writes consent event.
5. Mandate becomes `ACTIVE`.

### 4.2 Attempt a charge under a mandate
1. Payee or agent submits `{mandate_id, amount, payee, invoice_hash, attestation_refs}`.
2. Gateway checks: signature of caller, mandate status, scope, per-transaction cap, cumulative cap, expiry, and replay nonce.
3. Conditions are evaluated from signed attestations.
4. If all pass, an `EscrowLock` is created with the partner adapter.
5. Settlement instruction is issued; `Receipt` is generated.

### 4.3 Condition failure
1. Missing, invalid or contradictory attestations → no lock created, or an existing lock is cancelled.
2. Payer is notified; an `AuditEvent` records the exact failed condition.
3. Payee may resubmit with corrected attestations; no funds move until then.

### 4.4 Revoke
1. Payer signs a revocation with a fresh nonce.
2. Mandate and all children move to `REVOKED`; cached authorisations are invalidated.
3. Open locks are handled per mandate policy: released back to payer, or completed if irrevocably committed and attested.
4. Confirmation is shown with a signed revocation receipt.

### 4.5 Delegate to an AI agent
1. Payer creates a child mandate: narrower scope, lower caps, shorter expiry.
2. Agent presents its signed child mandate when attempting a charge.
3. Gateway verifies the parent chain and enforces the **intersection** of parent and child constraints.
4. Every agent action is attributed to the agent key and listed in the payer’s control room.

### 4.6 Dispute and arbitration
1. Either party opens a dispute against a settlement.
2. Evidence bundle = mandate + attestations + receipt + audit slice, all signed.
3. Arbiter attestor emits a signed decision; escrow adapter executes the outcome.
4. Final state is recorded immutably.

### 4.7 Selective receipt disclosure
1. Payer selects a receipt and a claim to prove, e.g. “on-time rent for 24 months”.
2. System produces a verifiable disclosure with only the minimum necessary data.
3. Verifier checks signatures without learning amounts or counterparties.

---

## 5. Functional requirements

| ID | Requirement | Phase |
| --- | --- | --- |
| FR-01 | Create, sign and register a mandate | MVP |
| FR-02 | Verify mandate signatures and canonical payloads | MVP |
| FR-03 | Enforce scope, per-txn cap, total cap and expiry | MVP |
| FR-04 | Revoke a mandate and propagate invalidation | MVP |
| FR-05 | Create and enforce child mandates | MVP |
| FR-06 | Emit, verify and store signed attestations | MVP |
| FR-07 | Evaluate conditions from attestations | MVP |
| FR-08 | Lock funds in a sandbox escrow adapter | MVP |
| FR-09 | Release or cancel a lock on settlement decision | MVP |
| FR-10 | Generate signed receipts | MVP |
| FR-11 | Append-only consent ledger and audit trail | MVP |
| FR-12 | Operator console with full read visibility and dual-control override | MVP |
| FR-13 | Replay protection via nonce and idempotency key | MVP |
| FR-14 | CSV evidence exports | MVP |
| FR-15 | Selective disclosure of receipts via Merkle commitments | MVP |
| FR-16 | Real partner-bank escrow adapter | Phase 2 |
| FR-17 | UPI Autopay/eMandate adapter | Phase 2 |
| FR-18 | Consent manager with DPDP erasure workflow | Phase 2 |
| FR-19 | Agent SDK and policy templates | Phase 2 |
| FR-20 | Attestor network and reputation | Phase 3 |
| FR-21 | Zero-fee UPI charge simulation with instant receipt | MVP |
| FR-22 | Rail adapter interface for UPI, cards, netbanking and wallets | MVP (simulated) |
| FR-23 | Platform SaaS metering without per-payment payer fee | Phase 2 |
| FR-24 | Real UPI / UPI Autopay adapter via bank or PSP partner | Phase 2 |

---

## 6. Non-functional requirements

| ID | Requirement | Target |
| --- | --- | --- |
| NFR-01 | Mandate verification latency | < 50 ms server-side |
| NFR-02 | Revocation propagation to all adapters | < 2 s |
| NFR-03 | Availability of authorization path | 99.9% in sandbox, higher in production |
| NFR-04 | Tamper evidence | Every consent and audit record hash-chained |
| NFR-05 | Privacy | No Aadhaar/card data stored; minimal PII; pseudonymous keys |
| NFR-06 | Idempotency | No double lock or double release under retry |
| NFR-07 | Separation of duties | No single operator can move user funds |
| NFR-08 | Observability | Structured logs, metrics, trace ids on every decision |
| NFR-09 | Isolation | Separate ports, DB, secrets and repo from all other projects |

---

## 7. Scope gates

### MVP — “fully functional sandbox”
Mandate lifecycle, delegation, attestations, conditions, escrow lock/release, receipts, consent ledger, audit, operator console, sandbox rail adapters, and Amanat Zero 0%-fee UPI simulation.

### Phase 2 — “partner-ready”
Real escrow adapter, UPI Autopay integration, DPDP consent manager, selective disclosure, agent SDK, security audit.

### Phase 3 — “network”
Attestor reputation, cross-platform receipts, regulator read-only portal, multi-partner routing.

### Explicitly out of scope
Lending, credit scoring decisions, PPI wallets, crypto assets, cross-border remittance, real card storage, and any feature requiring a licence the project does not hold.

---

## 8. Success metrics

| Metric | Why it matters |
| --- | --- |
| Authorization success rate under valid mandates | Core reliability |
| Median condition-to-release time | Proof that escrow is usable, not bureaucratic |
| Dispute rate per 1,000 settlements | Conditions should prevent disputes |
| Revocation propagation latency | User control must feel immediate |
| False-positive condition failures | Must stay low or merchants abandon the rail |
| Receipt verification time | Portable proof must be cheap to check |

---

## 9. UX principles

1. **The payer is the principal.** The interface always makes clear whose money it is and who authorised what.
2. **Conditions are readable by humans.** No opaque policy language in the payer flow.
3. **Every decision is explainable.** A charge is declined with the exact failed rule.
4. **Revocation is always one action away.** Never buried in settings.
5. **Agents are visibly delegated.** An agent payment is never disguised as a human payment.
6. **Proof belongs to the user.** Receipts are downloadable and independently verifiable.

---

## 10. Open product questions

- Which vertical is the wedge: gig work, rent, agriculture, or agentic commerce?
- Should conditions be user-authored or selected from vetted templates?
- Who is the arbiter when attestors conflict?
- What is the commercial payer: the merchant, the platform, or the escrow partner?

These are answered in [`GO_TO_MARKET.md`](GO_TO_MARKET.md) as recommendations, not assumptions.
