# SNSX Fin System · Amanat Pay Gateway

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

## Status: Nadi Admin source of truth, app-approved closed-loop sandbox

The repository contains a complete working sandbox/reference system in `src/`,
`tests/` and `public/`: signed mandates, child mandates, attestations, escrow,
receipts, selective disclosure, UPI Autopay eMandates, signed partner webhooks,
disputes/arbitration, signed reconciliation, DPDP consent/rights flows,
hash-chained audits, an operator console and an emergency kill switch.

On top of that, **SNSX Fin System · Amanat Pay Gateway** is a rebuilt
Razorpay-style sandbox product with four surfaces:

| Surface | Path | Purpose |
| --- | --- | --- |
| Public site | `/` | Positioning, fee wording, sandbox boundaries |
| Merchant dashboard | `/gateway` | Overview, transactions, links, products, customers, payouts, reports, developers, settings |
| Partner app bridge | `/partner` | Local **test/fallback only**: registration, login, approval queue, linked accounts, collections, payouts, balance. Returns HTTP `410` when Nadi integration is enabled. |
| Hosted checkout | `/pay/:slug` | Strict phone-matched account selection, approval flow and signed receipt |
| Operator console | `/admin` | Full record management, user detail, activities, connections, balances, tracking and safe controls |

### Nadi Admin integration (primary mode)

Set both `NADI_INTEGRATION_URL` and `NADI_INTEGRATION_KEY` to enable the real
SNSX Bank / Nadi Pay integration. The key is a server-to-server secret; keep it
outside Git (for local development, use an untracked env file).

With integration enabled:

1. Nadi Admin is the only account registry. Amanat mirrors active SNSX Bank
   `bank_accounts` and Nadi Pay wallet records whose final ten registered phone
   digits match the Amanat user's phone. It never creates, edits or verifies an
   account.
2. `GET /api/gateway/me` and `/api/gateway/available-accounts` sync Nadi before
   responding. If Nadi is unreachable, identity routes fail closed (`503`).
3. A connection request is created in Nadi Admin and delivered to the matching
   **SNSX Bank or Nadi Pay Android app**. It is shown only to the authenticated
   Nadi user who owns that account.
4. Only that app can accept or reject. The SNSX Bank app handles
   `SNSX_BANK`; the Nadi app handles `NADI_PAY`. There is no web approval
   surface.
5. Amanat mirrors the decision before treating a connection as `ACTIVE`.
   Cancel and disconnect revoke the app-side link first.
6. The operator console still cannot forge acceptance. It can cancel,
   disconnect or archive.
7. Payouts remain local Amanat sandbox ledger entries. This integration is
   **identity/linking only** — no bank API, no settlement rail and no real money.

The old `/partner` web surface and `/api/partner/*` endpoints return HTTP `410`
while integration is enabled. They remain available only as an explicit local
test/fallback mode when neither integration variable is set.

### Strict identity rule

A merchant — or any Amanat user, including a customer paying a link — can only
see and connect partner accounts whose **registered phone exactly equals their
Amanat phone**. The rules are enforced server-side:

1. A real account must exist in Nadi Admin (`source: 'NADI_ADMIN'`). In local
   fallback mode, a partner account exists in the local SNSX Bank / Nadi Pay
   bridge (`source: 'PARTNER'`, scrypt-hashed 4–8 digit PIN).
2. `GET /api/gateway/available-accounts` returns only final-ten-digit phone
   matches, and only Nadi-sourced rows while integration is enabled.
3. There is no phone-entry field, no demo accounts and no auto-provisioning.
   Legacy `/api/gateway/connect` and `/identities/provision` return HTTP `410`.
4. The user selects a visible matching account and creates a request.
5. The matching Android app must **accept** the request. Only acceptance creates
   an `ACTIVE` connection; rejection is final for that request and can be retried.
6. At most one accepted or pending connection exists per provider per user.
7. Payments require an accepted payer connection and an accepted merchant
   settlement connection. Payouts go only to accepted connections.
8. Accepted, pending, rejected and cancelled states are visible in the merchant
   dashboard, checkout and the operator console.

A one-time migration (`gateway_strict_identity_v1`) archives legacy `SEED` and
`SELF_DECLARED` identities, disconnects their connections and cancels their
pending requests. A second one-time migration
(`gateway_multi_account_identities_v1`) removes the legacy
`UNIQUE(provider, phone)` constraint so a phone can own several real SNSX Bank
accounts; partner-web rows keep a partial unique index.

### Verify

```bash
npm test                              # 37/37 passing
./node_modules/.bin/tsc --noEmit      # type-check clean
```

A live HTTP end-to-end script additionally checks the whole lifecycle against a
running server and passes **38/38** checks. The evidence covers strict
invisibility/mismatch, request → accept, link creation, payment blocked before
approval, settled payment with both connection IDs, receipt verification,
idempotent replay, partner collections/balance/payouts, dashboard payout
visibility, admin overview/user detail/balances/activity and the absence of a
forge-acceptance action.

Open the running sandbox at <http://127.0.0.1:8811/>, the merchant dashboard at
<http://127.0.0.1:8811/gateway> and the operator console at
<http://127.0.0.1:8811/admin>. The local partner bridge at `/partner` is
test-only and unavailable while Nadi integration is enabled.

### Honest boundary

This is deliberately:

- **sandbox-only — no real money, no real UPI, no bank connection**,
- **identity-only integration — Nadi Admin records and app approvals are real
  local records, but Amanat payouts/settlements remain sandbox ledger entries;
  no live bank API is contacted**,
- **a private GitHub repository, not a deployment**,
- **no Docker container, hosted address or production keys**,
- **no real-money, PSP or regulatory integration**.

The Nadi integration connects local Amanat to the SNSX Bank and Nadi Pay apps.
It is not a claim of bank verification, live settlement, regulatory approval or
a public release. The partner bridge is a functional test surface, not a
substitute for the mobile approval apps.

Public fee wording is **“0% Amanat platform fee on UPI”**. This repository makes
no zero-fee UPI claim, no RBI/NPCI approval claim and no live-settlement claim.

See [`SYSTEM_STATUS.md`](SYSTEM_STATUS.md) for the exact completeness boundary,
[`API.md`](API.md) for the endpoint surface and [`RUNBOOK.md`](RUNBOOK.md) to run,
test and demo the sandbox.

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

**SNSX Fin System · Amanat Pay Gateway** charges 0% Amanat platform fee on UPI
payments and monetises the rules engine as SaaS to platforms. Underneath it,
Amanat replaces the one-shot transaction with a **signed, revocable,
condition-aware Mandate**: funds are committed with a regulated escrow partner
and released only on verifiable attestations, while AI agents spend only through
hard-capped child mandates and users own portable, verifiable receipts with
selective disclosure.

Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.
