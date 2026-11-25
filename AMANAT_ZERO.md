# Amanat Zero — UPI-first, 0% payment fee

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**
>
> Status: **product decision appended to the specification. No code exists yet.**

---

## 1. The decision

Amanat will launch with a **UPI-first, zero-payment-fee mode** called **Amanat Zero**.

> **Amanat Zero charges 0% on UPI payments. Platforms pay a SaaS fee for the rules engine — mandates, escrow, attestations and receipts.**

The mandate layer remains the moat. Zero fee is the distribution hook, not the business model.

---

## 2. What “0% fee” honestly means

| Claim | Truth |
| --- | --- |
| “Zero platform fee on UPI” | **True.** UPI has no MDR. We do not add a per-payment fee. |
| “Zero cost to run the company” | **False.** Infrastructure, security, compliance and support cost money. |
| “Zero fee on cards” | **False.** Cards carry MDR and tokenisation costs. Never promise this. |
| “Zero fee forever” | Only while UPI MDR remains zero and platform SaaS covers costs. Policy can change; terms must say so. |

**User-facing promise:** “No fee on UPI payments.” Never “free forever, everything free.”

---

## 3. Rail strategy

Amanat Zero does **not** replace UPI. It sits on top of it.

```
Payer / platform / agent
        │  signed mandate + charge attempt
        ▼
Amanat mandate engine  ← the product
        │  rail instruction
        ▼
Rail adapters (swap without changing the engine)
  • UPI / UPI Autopay   → 0% MDR, instant, near-universal bank reach
  • IMPS / bank escrow  → conditional hold and settlement
  • Cards               → later, via partner, MDR applies
  • Netbanking          → later, via aggregator
  • Wallets             → later, via PPI partner, deprioritised
```

**One UPI integration through a bank/PSP partner reaches almost every Indian bank.** We do not integrate 100 banks separately.

---

## 4. Revenue model

| Revenue line | Charged to | Why it is fair |
| --- | --- | --- |
| Rules-engine SaaS | Platforms / merchants | They save dispute and reconciliation cost |
| Escrow facilitation | Platform, optional | Paid only when conditional release is used |
| Agent governance | Businesses deploying agents | Agent spend needs control and audit |
| Attestation verification | Attestor or payee, optional | Optional premium trust service |
| Receipt verification | Verifier, free to payer | Proof should stay free for the user |

**Never charge for revocation, consent withdrawal, or withholding a failed attestation.** That would make the moat a trap.

---

## 5. Speed

UPI is already near-instant. Amanat adds:

- server-side mandate verification target **< 50 ms**,
- revocation propagation target **< 2 s**,
- idempotent retries so network duplication cannot double-charge,
- no added step for the payer inside a valid mandate.

Speed comes from not adding friction, not from claiming to beat the UPI rail.

---

## 6. What is built now vs later

### Built now (fully functional sandbox, no real money)
- 0% UPI checkout simulation with instant settlement receipts
- Signed mandates, revocation, child mandates
- Signed attestations and condition evaluation
- Simulated escrow lock/release and rail adapters for UPI, cards, netbanking, wallets
- Receipt vault with verification
- Hash-chained consent and audit ledgers
- Operator console and end-to-end tests

### Later (after partners and approvals)
- Real UPI/Autopay adapter via bank/PSP
- Real partner-bank escrow
- Real card/netbanking/wallet adapters
- DPDP consent manager and selective disclosure
- Security audit and limited pilot

---

## 7. Why this is still extraordinary

A plain zero-fee gateway is a commodity and will be copied. Amanat Zero is different because:

1. **Zero fee gets the meeting.** Mandates, escrow and receipts win the customer.
2. **Disputes are prevented**, not reconciled afterwards.
3. **AI agents can spend safely** for the first time in India.
4. **Users own portable proof** of every settlement.
5. **Revenue comes from saved disputes**, not from squeezing payers.

---

## 8. Hard boundaries

- No real money, no real UPI, no real bank settlement in the sandbox.
- No claim of RBI/NPCI approval.
- No wallet, PPI, lending, crypto or cross-border movement.
- No card data stored; tokenisation only through a future partner.
- No “zero fee” claim applied to cards or any rail with MDR.

See [`LEGAL_AND_COMPLIANCE.md`](LEGAL_AND_COMPLIANCE.md).
