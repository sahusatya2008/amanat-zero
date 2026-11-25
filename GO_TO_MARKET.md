# Amanat — go-to-market and strategy

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**
>
> Status: **strategy document. No product is deployed.**

---

## 1. Positioning statement

**For** Indians and Indian businesses who need money to move only when the rules are met,
**Amanat** is a consent-programmable payment gateway where funds are committed under a signed, revocable mandate and released on verifiable proof.
**Unlike** collection-first gateways, Amanat gives the payer control, gives agents bounded authority, and gives every participant a portable, verifiable record.

---

## 2. Target segments, prioritised

| Priority | Segment | Pain | Amanat answer |
| --- | --- | --- | --- |
| **1 — wedge** | Gig and service platforms | Wage delays, proof-of-work disputes | Milestone release on signed delivery attestation |
| 2 | Rent and property managers | Deposits trapped, move-out disputes | Escrow with move-out attestation |
| 3 | Agriculture procurement | Quality/weight disputes, delayed payment | Weighbridge + quality attestations matched to invoice hash |
| 4 | Government and scheme delivery | Benefits without proof of delivery | Condition-linked disbursement with auditable trail |
| 5 | SHGs and families | Shared UPI PIN, no audit | Shared capped mandates with full consent ledger |
| 6 | Agentic-commerce builders | Agents cannot pay safely | Child mandates with hard caps, allow-lists and expiry |

**Recommendation:** enter through **gig and service platforms**. The pain is acute, the attestation already exists (delivery confirmation), the counterparties are reachable, and the volume is recurring. Once attestation infrastructure exists, rent and agriculture become adjacent rather than new products.

---

## 3. Partnership model

Amanat needs three kinds of partners, and should not attempt to be any of them:

| Partner type | Role | Why needed |
| --- | --- | --- |
| **Bank / licensed PA** | Holds escrow, executes settlement | Legal custody of funds |
| **Platform / merchant** | Creates charge attempts, consumes receipts | Distribution and use cases |
| **Attestor network** | Delivery, invoice, IoT, arbitration | Conditions need trustworthy evidence |

Start with **one bank/PA partner and one design-partner platform**. Depth beats breadth; a second bank before the first integration is stable is a distraction.

---

## 4. Commercial model options

These require counsel and partner negotiation; they are design options, not decisions.

| Model | Charged to | Basis |
| --- | --- | --- |
| Mandate platform fee | Platform / merchant | Per active mandate or per attempt |
| Escrow facilitation fee | Platform, or shared with payer | Per released lock |
| Attestation verification fee | Attestor or payee | Per verified attestation |
| Agent governance fee | Business deploying agents | Per agent mandate |
| Receipt verification | Verifier, free to payer | Per verification |

**Principle:** the payer should not be punished for exercising revocation or for withholding attestation. Never charge for consent withdrawal.

---

## 5. Moat and defensibility

1. **Consent ledger** — a verifiable history that becomes more useful with every mandate.
2. **Attestation graph** — trusted attestors become an asset competitors cannot copy quickly.
3. **Receipt portability** — once users carry receipts, switching cost rises for platforms, not users.
4. **Agent policy templates** — safe defaults become the standard builders reach for.
5. **Partner integration depth** — bank/PA integrations take time and are not trivially replicated.

The moat is **evidence and trust infrastructure**, not payment throughput. Throughput is commodity; verifiable conditions are not.

---

## 6. Competitive framing

Do not compete on “better checkout”. Compete on a category others are not in:

| Competitor frame | Amanat frame |
| --- | --- |
| “We collect payments faster” | “We make payment conditional on proof” |
| “We reduce failed transactions” | “We eliminate disputes before they start” |
| “We offer recurring billing” | “We offer revocable, scoped authority” |
| “We give you dashboards” | “We give the user a receipt they own” |

---

## 7. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Partner bank slow to integrate | Build sandbox adapter first; prove journeys before partner dependency |
| Attestors collude or are wrong | Trust domains, signed claims, reputation in Phase 3, arbitration |
| Conditions too strict, payments stall | Template conditions, clear decline reasons, payer override with audit |
| Regulatory delay | Sandbox-only operation; never imply approval; staged gates |
| “consent fatigue” | One mandate covers many charges; revocation is one action |
| Agent misuse | Hard caps, allow-lists, expiry, full attribution, instant kill |
| Novelty claim challenged | Prior-art review before any public claim |

---

## 8. 90-day plan

| Days | Deliverable | Gate |
| --- | --- | --- |
| 0–15 | Full spec, legal map, product decision record | User approval |
| 16–45 | Sandbox MVP: mandates, revocation, attestations, escrow, receipts, console | All MVP journeys pass |
| 46–60 | Security review, threat model, independent test pass | No critical findings |
| 61–75 | Design-partner conversations with one platform and one bank/PA | Written interest |
| 76–90 | Compliance opinion scope, regulatory path paper, pilot design | Decision to proceed or pause |

**Nothing goes live, and no real money moves, in the first 90 days.**

---

## 9. What success looks like

A design partner can say:

> “Our workers are paid the moment delivery is confirmed, the payer can revoke authority instantly, and every payment comes with proof the worker owns.”

If that sentence is true in a sandbox with signed attestations and a simulated escrow, the product idea is validated. Real money comes later, with partners and permission.

---

## 10. Amanat Zero go-to-market update

**Opening line:** “0% Amanat platform fee on UPI payments. Proof on every payment.”

- The 0% UPI promise is the **hook**; mandate, escrow and receipts are the **product**.
- Monetisation is **platform SaaS**, not per-payment payer fees — see [`AMANAT_ZERO.md`](AMANAT_ZERO.md).
- Lead with gig/service platforms: they feel both MDR and dispute cost.
- Cards, netbanking and wallets are presented as **roadmap adapters**, never as launch claims.
- Any competitor copying “zero platform fee” still has to copy the consent ledger, attestation graph and portable receipts.
