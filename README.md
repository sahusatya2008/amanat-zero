# Amanat — new independent project workspace

**Working title:** Amanat (अमानत — "that which is entrusted")
**Tagline:** **Pay with rules, not just a tap.**

This folder is a **completely separate** project workspace. It is a sibling of
`~/Documents/payements` and shares nothing with the NADI Pay / SNSX Bank project.

## Isolation rules (non-negotiable)

- No files here may be written to `~/Documents/payements`.
- No changes to the running `nadi-pay` Docker container, its port `8000`, its
  database, its GitHub repository, or the `payments.snsx.earth` hostname/tunnel.
- This project uses its own ports, its own database, its own credentials and its
  own private Git repository.
- Nothing in this folder is deployed until separately and explicitly authorised.

## Status: complete sandbox/reference implementation

The written specification and a **complete working sandbox/reference system**
now exist in `src/`, `tests/` and `public/`: mandates, child mandates,
attestations, escrow, receipts, selective disclosure, UPI Autopay eMandates,
signed partner webhooks, disputes/arbitration, signed reconciliation, DPDP
consent/rights flows, hash-chained audits, an operator console and an emergency
kill switch. It also includes the **SNSX Fin System · Amanat Pay Gateway** as a
full Razorpay-style sandbox product:

- a public landing page at `/`,
- a merchant dashboard at `/gateway` (overview, transactions, payment links,
  products, customers, payouts, reports/CSV, developers and settings),
- a hosted checkout at `/pay/:slug` with inline sign-in/signup, identity
  connection and a signed receipt, and
- an operator console at `/admin`.

The gateway covers self-registration, sandbox wallets, a local SNSX Bank / Nadi
Pay identity registry, payment links with optional photos and rules, products,
customers, sandbox payouts, test API keys, simulated HMAC-signed webhooks,
filtered payments, CSV exports, refunds, public link/receipt verification and a
local partner-app event outbox. **Any phone can be added to the local sandbox
registry**, fixing the earlier "no active sandbox identity for that phone"
failure. `npm test` passes **26/26**.

Open the landing page at <http://127.0.0.1:8811/>, the merchant dashboard at
<http://127.0.0.1:8811/gateway> and the operator console at
<http://127.0.0.1:8811/admin>.

It is still deliberately:

- **sandbox-only — no real money, no real UPI, no bank connection**,
- **closed-loop — SNSX/Nadi identities are stored in a local registry; every phone is a self-declared sandbox identity, not bank verification, and no external app or API is contacted**,
- **a private GitHub repository (`origin`), not a deployment**,
- **no Docker container, hosted address or production keys**,
- **no real-money, PSP or regulatory integration**.

See [`SYSTEM_STATUS.md`](SYSTEM_STATUS.md) for the exact completeness boundary
and [`RUNBOOK.md`](RUNBOOK.md) to run it. Real money moves only after legal
review, regulated partners and required approvals.

## Specification index

| Document | What it covers |
| --- | --- |
| [`IDEA.md`](IDEA.md) | The thesis, the signed Mandate primitive, four pillars, differentiation, honest novelty statement |
| [`AMANAT_ZERO.md`](AMANAT_ZERO.md) | The UPI-first mode: honest 0% platform-fee promise, rail strategy, SaaS monetisation |
| [`PRODUCT_SPEC.md`](PRODUCT_SPEC.md) | Actors, core objects, mandate lifecycle, seven journeys, FR/NFR, scope gates, UX principles |
| [`TECHNICAL_ARCHITECTURE.md`](TECHNICAL_ARCHITECTURE.md) | Services, logical data model, cryptography, API surface, state machines, security controls, build order |
| [`LEGAL_AND_COMPLIANCE.md`](LEGAL_AND_COMPLIANCE.md) | Indian regulatory map, hard boundaries, DPDP-by-design, contracts, path to real-money operation |
| [`GO_TO_MARKET.md`](GO_TO_MARKET.md) | Positioning, priority segments, partners, commercial options, moat, risks, 90-day plan |
| [`PARTNER_AND_REGULATORY_PLAN.md`](PARTNER_AND_REGULATORY_PLAN.md) | Bank/PA diligence, UPI Autopay design, escrow/reconciliation, DPDP, audit gates, RBI/IoRS application outline |
| [`SYSTEM_STATUS.md`](SYSTEM_STATUS.md) | What is complete now, what is simulated, and what remains externally gated |
| [`RUNBOOK.md`](RUNBOOK.md) | How to run, test and demo the working sandbox |
| [`API.md`](API.md) | Endpoints, signed payloads, condition types, selective disclosure |

## One-sentence description

**Amanat Zero** charges 0% Amanat platform fee on UPI payments and monetises the
rules engine as SaaS to platforms. Underneath it, Amanat replaces the one-shot
transaction with a **signed, revocable, condition-aware Mandate**: funds are
committed with a regulated escrow partner and released only on verifiable
attestations, while AI agents spend only through hard-capped child mandates and
users own portable, verifiable receipts with selective disclosure.

Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.
