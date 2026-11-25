# Amanat — legal and compliance design

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**
>
> **This document is an engineering and product analysis, not legal advice.** Any real deployment must be reviewed by qualified Indian counsel and authorised by the relevant regulator and regulated partners.

---

## 1. The central legal constraint

A payment product in India faces one decisive question: **does it hold money?**

If it does, it needs authorisation. Amanat is designed so the answer is **no**:

- Funds in an Amanat Lock sit in an escrow account held by a **partner bank or RBI-licensed payment aggregator**.
- The platform issues instructions; it never takes custody, never runs a pooled balance, and never creates value.
- The platform’s role is a **technology facilitator / software service provider** to regulated entities.

This single design choice removes most of the licensing burden and is why the architecture must not be “simplified” later into a wallet.

---

## 2. Regulatory map

| Area | Relevance to Amanat | Design response |
| --- | --- | --- |
| **Payment and Settlement Systems Act, 2007** | Governs payment systems in India | Operate only through authorised systems and partners |
| **RBI Payment Aggregator / Gateway guidelines** | Determines who may collect and hold funds | Partner with a licensed PA; platform is not the PA |
| **UPI and UPI Autopay / eMandate** | Natural rail for mandate-backed recurring and scoped payments | Integrate through a bank/PSP partner; follow NPCI specs |
| **PPI (Prepaid Payment Instruments) rules** | A stored-value wallet would require authorisation | **No PPI, no wallet, no internal balance** |
| **KYC / AML / PMLA** | Identity and monitoring obligations | Inherited from partner; platform records references, not raw KYC documents |
| **DPDP Act, 2023** | Consent, purpose limitation, minimisation, erasure, breach | Consent manager, consent receipts, minimal PII, erasure workflow |
| **IT Act, 2000** and rules | Electronic records, signatures, intermediary obligations | Hash-chained records, verified electronic signatures, grievance process |
| **Indian Contract Act, 1872** | Mandate is akin to an authority/agency instruction | Clear tripartite terms; mandate text is the contractual authority |
| **Indian Evidence Act** | Admissibility of electronic evidence | Canonical signed payloads and audit chains preserve integrity |
| **Consumer Protection Act, 2019** | Service deficiency and unfair trade practices | Transparent decline reasons, grievance redressal, arbitration outcome records |
| **RBI Tokenisation** | Card data storage | **No card data stored**; no CVV, no PAN, no card token vault |

---

## 3. What Amanat must never do

These are hard boundaries, not preferences:

1. **Hold or pool customer funds.**
2. **Issue a wallet, prepaid value, or any stored value instrument.**
3. **Lend, advance credit, or make creditworthiness decisions.**
4. **Create a cryptocurrency or any private money.**
5. **Move money cross-border** without separate approval and partner arrangements.
6. **Store Aadhaar numbers, full card data, CVV, or net-banking credentials.**
7. **Perform KYC itself** as a substitute for a regulated partner.
8. **Present an operator override as unauditable or unilateral.**
9. **Claim regulatory approval or “RBI-backed” status** without written authorisation.
10. **Market as “never built before”** without a prior-art review.

---

## 4. Consent and data protection by design

DPDP compliance is structural, not a policy page.

| Requirement | Implementation |
| --- | --- |
| Free, specific, informed, unconditional consent | Mandate is explicit, scoped, signed and versioned |
| Notice | Human-readable mandate summary before signing |
| Purpose limitation | Each mandate names payee scope and conditions; no reuse outside it |
| Data minimisation | Pseudonymous key ids; no Aadhaar; no raw KYC documents |
| Consent receipts | Signed consent events written to the hash-chained ledger |
| Ease of withdrawal | One-action signed revocation with immediate propagation |
| Data principal rights | Access, correction and erasure flows in Phase 2 |
| Breach notification | Audit chain enables precise scope identification |
| Children’s data | Excluded from MVP; explicit design needed before inclusion |

---

## 5. Contractual structure

A real deployment requires a set of agreements, to be drafted by counsel:

1. **Platform–partner bank/PA agreement** — defines escrow accounts, instruction authority, settlement timing and liability.
2. **Payer terms** — mandate authority, revocation rights, fee disclosure, grievance path.
3. **Payee terms** — acceptance of conditions, attestation duties, chargeback/arbitration obligations.
4. **Attestor agreement** — accuracy duties, signature responsibilities, liability for false attestations.
5. **Agent authority terms** — parent/child mandate delegation, caps, revocation, audit access.
6. **Grievance and arbitration policy** — evidence bundle and decision record.
7. **DPDP-consistent privacy notice and consent manager policy.**

---

## 6. Security and audit obligations

- Hash-chained consent and audit ledgers with independent verification.
- Dual control for any operator override; no single-admin fund movement.
- Role-based access with least privilege and time-bound elevations.
- Encryption in transit and at rest; HSM-backed keys in production.
- Logical separation of environments; no production data in sandbox.
- Regular independent penetration testing and secure code review before real money.
- Incident response runbook with regulator/partner notification paths.

---

## 7. Path to real-money operation

| Stage | Gate |
| --- | --- |
| **0 — Sandbox** | No real funds; simulated partners; full journeys and tests |
| **1 — Design partners** | Signed term sheets with a bank/PA and one vertical platform |
| **2 — Compliance review** | Indian counsel opinion, DPDP audit, security audit, ISO 27001 readiness |
| **3 — Regulatory sandbox / approval** | Appropriate RBI/NPCI engagement; partner sponsorship |
| **4 — Limited pilot** | One vertical, capped volumes, daily reconciliation with partner |
| **5 — General availability** | Only after approvals, monitoring, and grievance maturity |

No stage may be skipped because of commercial pressure.

---

## 8. Disclosures to users

Every payer must be told, in plain language:

- who holds their money,
- that the platform never holds funds,
- exactly what the mandate permits,
- how to revoke it,
- what conditions release funds,
- what data is collected and why,
- how to complain, and
- that sandbox demonstrations move no real money.

---

## 9. Summary

Amanat’s legal strategy is not to argue around regulation; it is to **sit inside it correctly**: no custody, no licence the platform does not hold, regulated partners for money movement, consent as a signed object, and auditability as a default. That is what makes the idea deployable rather than merely impressive.

---

## 10. The zero-fee claim

- **Amanat charges no platform fee on UPI.** NPCI has notified MDR on select UPI P2M transactions above ₹2,000, but implementation was deferred post-Diwali to a date to be notified separately. The honest claim is “0% Amanat platform fee”, not “free UPI”. Rail/partner charges must be disclosed separately. See [`PARTNER_AND_REGULATORY_PLAN.md`](PARTNER_AND_REGULATORY_PLAN.md).
- The platform’s revenue is a **SaaS fee to platforms** for the rules engine, not a hidden charge on payers.
- **Cards and wallets are not zero-fee**: MDR and partner costs apply. Marketing must never generalise the UPI promise to those rails.
- Fee disclosure is part of the mandate summary: the payer always sees `fee_paise` before signing.
- Revocation, consent withdrawal, and failed attestations are **never monetised**.
