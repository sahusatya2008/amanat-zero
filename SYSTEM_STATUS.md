# SNSX Fin System · Amanat Pay Gateway — system status and completeness boundary

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**
>
> **Status:** complete **strict-identity, partner-approved closed-loop sandbox**.
> Not legal advice. No RBI/NPCI approval, bank/PA agreement, live external-app
> integration, deployment or real-money capability is claimed. No claim is made
> that market impact is guaranteed.

---

## 1. What “complete” means here

The Amanat product system is complete **as a self-contained, signed, auditable
reference implementation**. Every product surface in the specification has a
working local implementation, an API, operator visibility and automated tests.

The Amanat Pay Gateway layer is complete **as a genuine local closed-loop
lifecycle**: strict phone matching, partner registration, partner approval,
accepted-only connections, attributed payments and payouts, partner-side
collections and a full operator console. It is not a claim of live SNSX Bank or
Nadi Pay integration.

What is **not** complete is the regulated real-money system. That cannot be
completed from this repository alone: it requires a licensed bank/PA partner,
UPI member credentials, contracts, security audits, legal review and any
regulatory permissions described in
[`PARTNER_AND_REGULATORY_PLAN.md`](PARTNER_AND_REGULATORY_PLAN.md).

---

## 2. Built and tested now

| Layer | Status | Evidence |
| --- | --- | --- |
| Canonical JSON + Ed25519 domain-separated signing | Complete | `src/crypto.ts`, tests |
| Principals, mandates, child mandates, revocation | Complete | `src/core.ts`, tests |
| Signed attestations and seven condition types | Complete | `src/core.ts`, tests |
| Simulated escrow locks, release, cancel, idempotency | Complete | `src/core.ts`, tests |
| Signed receipts with Merkle selective disclosure | Complete | `src/disclosure.ts`, tests |
| Hash-chained consent and audit ledgers | Complete | `src/core.ts`, tests |
| UPI Autopay eMandate derivation and lifecycle | Complete (sandbox) | `src/core.ts`, tests |
| NPCI attempt/retry and peak-hour policy encoding | Complete (sandbox) | `isPeakHour`, `checkEmandateForCharge`, tests |
| Signed partner webhook verification and dedupe | Complete | `processPartnerWebhook`, tests |
| Disputes, arbiter decisions, evidence hash and refunds | Complete | `src/assurance.ts`, tests |
| Reconciliation import, break classification, signed reports | Complete | `src/assurance.ts`, tests |
| DPDP notices, consent, withdrawal, rights requests | Complete (readiness) | `src/privacy.ts`, tests |
| Emergency kill switch | Complete | `setKillSwitch`, tests |
| Public landing page and merchant dashboard | Complete | `public/landing.html`, `public/gateway.html`, tests |
| Strict same-phone partner account discovery | Complete (local bridge) | `availableAccounts`, `requestConnection`, tests |
| Partner registration, PIN hashing, session handling | Complete (local bridge) | `public/partner.html`, `registerPartnerAccount`, tests |
| Request → partner accept/reject/cancel lifecycle | Complete | `gateway_connection_requests`, `acceptPartnerRequest`, tests |
| Accepted-only payment settlement and attribution | Complete (sandbox) | `payLink`, `gateway_settlements`, tests |
| Accepted-only payouts and partner payout feed | Complete (sandbox) | `requestPayout`, `partnerMe`, tests |
| Partner app: accounts, collections, balance, transactions | Complete (local bridge) | `public/partner.html`, `partnerMe`, tests |
| Rebuilt operator console: records, users, activity, balances, controls | Complete | `public/admin.html`, `/api/admin/gateway/*`, tests |
| Hosted checkout with strict payer account selection and signed receipt | Complete (closed-loop sandbox) | `public/pay.html`, `src/gateway.ts`, tests |
| Products, customers, filtered reports and CSV | Complete (sandbox) | `src/gateway.ts`, `src/app.ts`, tests |
| Test API keys and simulated HMAC-SHA256 webhooks | Complete (local only, no outbound call) | `src/gateway.ts`, tests |
| Merchant analytics, refunds, public link/receipt verification | Complete (sandbox) | `src/gateway.ts`, tests |
| Partner-app event outbox and admin gateway visibility | Complete (local only) | `gateway_events`, `/api/admin/gateway/*`, tests |
| Automated test suite | **35/35 passing** | `npm test` |
| Live HTTP end-to-end check | **38/38 passing** | Local script against `127.0.0.1:8811` |
| Type-check | Clean | `./node_modules/.bin/tsc --noEmit` |

Run it with `npm start`. Open the landing page at
<http://127.0.0.1:8811/>, the merchant dashboard at
<http://127.0.0.1:8811/gateway>, the partner app at
<http://127.0.0.1:8811/partner> and the operator console at
<http://127.0.0.1:8811/admin>.

### Strict identity invariants

1. Only partner accounts with the **exact same normalised phone** as the Amanat
   user are visible.
2. No phone-entry field, demo account or auto-provisioning exists; the legacy
   endpoints return HTTP `410`.
3. A request is inert until the addressed partner account accepts it.
4. At most one accepted or pending connection exists per provider per user.
5. Payments require an accepted payer connection and an accepted merchant
   settlement connection.
6. Payouts go only to accepted connections.
7. Operators can cancel, disconnect, suspend and archive, but **cannot forge
   partner acceptance**.
8. A one-time migration (`gateway_strict_identity_v1`) archives legacy `SEED` and
   `SELF_DECLARED` identities, disconnects their connections and cancels their
   pending requests.

---

## 3. What is deliberately simulated

| Item | Sandbox behaviour | Real-world replacement |
| --- | --- | --- |
| Rail execution | `SANDBOX-` references, instant local settlement | Bank/PA UPI or IMPS adapter with signed webhooks |
| Escrow | Local lock rows; no funds exist | RBI-compliant escrow with a Scheduled Commercial Bank |
| UPI eMandate | Payer-signed request + simulated AFA | UPI app AFA through an NPCI-member PSP/bank |
| Webhooks | Locally signed partner key | Partner KMS/HSM key, mTLS, replay protection |
| MDR/fees | Amanat platform fee shown as `0`; partner MDR not simulated | Disclose NPCI/partner MDR separately before signing/charge |
| Identity/KYC | Registered public keys only | Partner KYC/CKYCR, CKYCR-based due diligence |
| DPDP evidence | Signed notice/consent/withdrawal ledger | Full notices, rights, retention and breach workflow under counsel |
| Audit | SQLite hash chains | Append-only WORM/HSM-backed audit store with India residency |
| Gateway identities | Local partner registry with scrypt-hashed PINs, matched strictly by phone | Bank/PA KYC + CKYCR verification, consent and AFA inside the real partner app |
| Partner app | Local `/partner` bridge for registration, approvals, accounts, collections and payouts | Authenticated SNSX/Nadi app surfaces through contracted partner APIs |
| Partner consent | Accept/reject recorded locally with partner attribution | Partner-signed consent/approval delivered through authenticated APIs |
| Gateway wallet | Local sandbox credits and ledger rows | Partner-held wallet/escrow; Amanat never holds funds |
| Gateway settlement | Payer credit debited, merchant credited, `SANDBOX-GW-` ref | Bank/PA settlement with signed webhooks and daily reconciliation |
| Partner app updates | `gateway_events` rows marked `QUEUED` | Authenticated event delivery to SNSX/Nadi apps after contracts |

No UPI PIN, card PAN/CVV, bank credential, production key, tunnel token or
runtime database is present in the repository.

---

## 4. What remains externally gated

1. **Legal review** — PG carve-out, DPDP roles, contracts and fee wording.
2. **Partner selection and APIs** — bank/PA with UPI Autopay, escrow, settlement
   and authenticated SNSX/Nadi app interfaces. The local bridge is not a
   substitute for these contracts and credentials.
3. **Security gates** — threat model, CERT-In empanelled VAPT, key management,
   BCP/DR.
4. **Regulatory route** — RBI Regulatory Sandbox/IoRS application if sought;
   sandbox exit is not approval.
5. **Controlled pilot** — internal value caps first, then limited external cohort
   with daily reconciliation.
6. **Launch decision** — written go/no-go with named owners; no automatic
   promotion.

See [`PARTNER_AND_REGULATORY_PLAN.md`](PARTNER_AND_REGULATORY_PLAN.md) for the
diligence checklist, term-sheet clauses, application outline and pilot stages.

---

## 5. Honest claim

SNSX Fin System · Amanat Pay Gateway can honestly say:

> **“A complete, signed, revocable, condition-aware mandate engine with
> partner-owned escrow, portable receipts and a 0% Amanat platform fee on UPI —
> plus a closed-loop gateway sandbox in which identity visibility is strictly
> phone-matched and every connection requires partner-app acceptance.”**

It must not say:

- “RBI approved” or “NPCI certified”;
- “free UPI”, “zero cost UPI” or “zero-fee UPI”;
- “live bank settlement”, “live SNSX/Nadi integration” or “real money enabled”;
- “guaranteed to change Indian fintech”.

Market impact is something users, partners and regulators decide. This system is
a working, independently verifiable foundation for that attempt.
