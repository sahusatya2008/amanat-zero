# Amanat — product idea

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**

**Working title:** Amanat (अमानत — “that which is entrusted”)
**Tagline:** **Pay with rules, not just a tap.**

---

## 1. The one-sentence thesis

Every payment gateway in India is built around the **transaction** — a one-shot “send ₹X to Y now.” Amanat is built around the **instruction** — a signed, revocable, condition-aware authorization that governs what money may move, when, to whom, and on whose authority.

---

## 2. The flaw in the existing model

UPI is a remarkable public utility, and Razorpay, PayU, Cashfree, Paytm and others are excellent collection pipes. But they all inherit the same assumptions:

| Assumption | Consequence |
| --- | --- |
| Payment is a one-shot event | No living authority; every payment starts from zero |
| Consent is a checkbox | No cryptographic proof of what was authorised, or when |
| Merchant is the initiator | Payer cannot express conditions on their own money |
| Settlement is immediate and unconditional | Escrow, milestones and proof-of-delivery are bolted on manually |
| Data belongs to the gateway | The payer cannot carry their payment history anywhere |
| Humans are the only actors | AI agents have no safe way to spend on a user’s behalf |

The result: gig wages are paid late and disputed, rent deposits are trapped, agricultural procurement relies on trust, families share UPI PINs, and AI agents either cannot pay at all or are given dangerously broad access.

---

## 3. The new primitive: the signed Mandate

A **Mandate** is a first-class, signed object registered with the gateway:

```json
{
  "v": 1,
  "kind": "amanat-mandate",
  "id": "sha256(canonical fields + domain)",
  "payer": "payer key id",
  "payee_scope": { "type": "category", "value": "travel" },
  "per_txn_cap_paise": 800000,
  "total_cap_paise": 2000000,
  "valid_until": 1790000000000,
  "conditions": [
    { "type": "invoice_hash_match", "attestor": "merchant" },
    { "type": "delivery_confirmation", "attestor": "logistics_partner" }
  ],
  "revocation_key_id": "payer key id",
  "version": 1,
  "sig": "base64 Ed25519 signature"
}
```

Properties:

- **Signed by the payer’s device key**, verified against a registered public key.
- **Enforced by the gateway** at authorization time — caps, scope, expiry and conditions are not advisory.
- **Revocable instantly** with a signed revocation event; caches and partner adapters are invalidated.
- **Delegable**: a payer issues a narrower *child mandate* to an AI agent, employee or family member.
- **Condition-aware**: release depends on signed attestations, not on a phone call.

### Why this is not UPI Autopay

UPI Autopay/eMandate is recurring, merchant-bound and bank-managed. Amanat mandates are **cross-merchant, category-scoped, conditional, delegable, and revocable by the payer with cryptographic proof**. Autopay is a payment product; a mandate is an authorization instrument.

---

## 4. The four pillars

### 4.1 Mandate-first authorization
Consent stops being a UI checkbox and becomes a versioned, signed, auditable object with an explicit lifetime and scope. Every attempted charge is tested against it. Every decision is logged.

### 4.2 Amanat Lock — conditional escrow
Funds are **committed** into an escrow account held by a partner bank or licensed payment aggregator. The gateway never holds money. Release occurs when signed attestations satisfy the mandate’s conditions: an invoice hash match, a delivery confirmation, a geofence event, an IoT reading, or a reasoned human arbitration.

This is the mechanism that turns “trust me” into “show me the proof.”

### 4.3 Agent-native payments
AI agents receive child mandates with hard caps, allow-listed payees and short expiry. They cannot exceed the mandate, cannot pay an unlisted party, and can be killed instantly. Every agent action is attributable and auditable. No Indian payment gateway is designed this way today.

### 4.4 Portable Payment Passport
Every settlement produces a signed, user-owned receipt. Using hash commitments and selective disclosure, a user can prove a claim — “24 months of on-time rent”, “50 completed deliveries” — without exposing amounts, counterparties or locations. Data minimisation is structural, not a promise. This is a consent-respecting bridge from informal work to formal credit.

---

## 5. Real Indian use cases

| Use case | What changes |
| --- | --- |
| Gig and domestic work | Wages release when delivery/service is attested — no 30-day float, no “payment pending” disputes |
| Rent and deposits | Deposit locked in escrow, automatically released on a move-out attestation |
| Agriculture procurement | Payment releases when weighbridge and quality attestations match the invoice hash |
| Government schemes | Benefits tied to verifiable proof of delivery or work, with a public-auditable trail |
| Self-help groups and families | Shared capped mandates with full audit — no shared UPI PIN, no unilateral drain |
| AI agents | Book travel, pay APIs, reorder stock inside a cap the user controls and can revoke |

---

## 6. How it is different, concretely

| Existing gateway | Amanat |
| --- | --- |
| Merchant onboarding + checkout | User-issued mandate + enforcement |
| One-shot capture | Living authorization with revocation |
| Consent = checkbox | Consent = signed, versioned object |
| Reconciliation after payment | Condition-linked settlement |
| Refund as reversal | Rule-based escrow release |
| Gateway owns the data | User owns portable receipts |
| Human-only checkout | Human **and** agent sub-mandates |
| Dispute handled by support ticket | Dispute resolved by attestation evidence |

---

## 7. Legal viability by design

Amanat deliberately avoids the licence traps that kill most payment ideas:

- The gateway is a **technology facilitator**, not a holder of funds. Escrow sits with an RBI-licensed partner bank or payment aggregator.
- UPI Autopay/eMandate and bank escrow accounts are the underlying rails; no new money is created.
- **No PPI, no lending, no crypto, no cross-border movement** without separate approval.
- **DPDP Act 2023** is implemented structurally: consent manager, purpose limitation, minimisation, erasure and consent receipts.
- KYC/AML is inherited from the regulated partner, with transaction monitoring on the platform.

See [`LEGAL_AND_COMPLIANCE.md`](LEGAL_AND_COMPLIANCE.md).

---

## 8. Honest novelty statement

I cannot claim that nobody, anywhere, has ever combined these ideas. A prior-art review is required before any public novelty claim. What can be said confidently is that this **specific combination** — user-owned signed mandates, conditional escrow, agent delegation and portable receipts — is new to the Indian payments context, and is designed to be buildable and lawful rather than merely visionary.

---

## 9. What “fully functional” means here

A first release is fully functional when a sandbox user can:

1. create and sign a mandate,
2. let a merchant or agent attempt a charge under it,
3. have conditions evaluated from signed attestations,
4. see funds lock and release against a simulated bank escrow,
5. revoke the mandate and observe immediate enforcement,
6. receive a verifiable receipt, and
7. have every step visible in an auditable operator console.

Real-money operation is a later, separately authorised phase with a regulated partner.

---

## 10. Amanat Zero — the launch mode

The product will launch as **Amanat Zero**: a UPI-first mode with **0% Amanat
platform fee on UPI payments**. The company is funded by a SaaS fee to platforms
for the mandate, escrow, attestation and receipt engine — never by charging
payers for revoking consent. NPCI has notified MDR on select UPI merchant
transactions, so marketing must never say “free UPI”; rail/partner charges are
disclosed separately. Cards, netbanking and wallets are later adapters, not
launch promises. Zero platform fee opens the door; the mandate moat closes the
deal. See [`AMANAT_ZERO.md`](AMANAT_ZERO.md) and
[`PARTNER_AND_REGULATORY_PLAN.md`](PARTNER_AND_REGULATORY_PLAN.md).
