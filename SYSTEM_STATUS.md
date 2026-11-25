# Amanat Zero — system status and completeness boundary

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**
>
> **Status:** complete **sandbox/reference implementation**. Not legal advice.
> No RBI/NPCI approval, bank/PA agreement, deployment or real-money capability
> is claimed. No claim is made that market impact is guaranteed.

---

## 1. What “complete” means here

The Amanat product system is complete **as a self-contained, signed, auditable
reference implementation**. Every product surface in the specification has a
working local implementation, an API, operator visibility and automated tests.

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
| Browser WebCrypto workbench and operator console | Complete | `public/admin.html`, syntax + HTTP smoke |
| Public landing page and merchant dashboard | Complete | `public/landing.html`, `public/gateway.html`, HTTP smoke |
| Hosted checkout with identity connection and signed receipt | Complete (closed-loop sandbox) | `public/pay.html`, `src/gateway.ts`, tests |
| Amanat Pay Gateway: registration, wallet, connections, links | Complete (closed-loop sandbox) | `src/gateway.ts`, tests |
| Local identity registry with any-phone auto-provisioning | Complete (self-declared sandbox identities) | `provisionIdentity`, `connectIdentity`, tests |
| Products, customers, payouts, filtered reports and CSV | Complete (sandbox) | `src/gateway.ts`, `src/app.ts`, tests |
| Test API keys and simulated HMAC-SHA256 webhooks | Complete (local only, no outbound call) | `src/gateway.ts`, tests |
| Merchant analytics, refunds, public link/receipt verification | Complete (sandbox) | `src/gateway.ts`, tests |
| Partner-app event outbox and admin gateway visibility | Complete (local only) | `gateway_events`, `/api/admin/gateway/*`, tests |
| Automated test suite | **26/26 passing** | `npm test` |

Run it with `npm start`. Open the landing page at
<http://127.0.0.1:8811/>, the merchant dashboard at
<http://127.0.0.1:8811/gateway> and the operator console at
<http://127.0.0.1:8811/admin>.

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
| Gateway identities | Any phone added to a local sandbox registry; seed phones plus `SELF_DECLARED` entries | Bank/PA KYC + CKYCR verification, user consent and AFA |
| Gateway wallet | Local sandbox credits and ledger rows | Partner-held wallet/escrow; Amanat never holds funds |
| Gateway settlement | Payer credit debited, merchant credited, `SANDBOX-GW-` ref | Bank/PA settlement with signed webhooks and daily reconciliation |
| Partner app updates | `gateway_events` rows marked `QUEUED` | Authenticated event delivery to SNSX/Nadi apps after contracts |

No UPI PIN, card PAN/CVV, bank credential, production key, tunnel token or
runtime database is present in the repository.

---

## 4. What remains externally gated

1. **Legal review** — PG carve-out, DPDP roles, contracts and fee wording.
2. **Partner selection** — bank/PA with UPI Autopay, escrow and settlement capability.
3. **Security gates** — threat model, CERT-In empanelled VAPT, key management, BCP/DR.
4. **Regulatory route** — RBI Regulatory Sandbox/IoRS application if sought; sandbox exit is not approval.
5. **Controlled pilot** — internal value caps first, then limited external cohort with daily reconciliation.
6. **Launch decision** — written go/no-go with named owners; no automatic promotion.

See [`PARTNER_AND_REGULATORY_PLAN.md`](PARTNER_AND_REGULATORY_PLAN.md) for the
diligence checklist, term-sheet clauses, application outline and pilot stages.

---

## 5. Honest claim

Amanat Zero can honestly say:

> **“A complete, signed, revocable, condition-aware mandate engine with partner-owned escrow, portable receipts and a 0% Amanat platform fee on UPI.”**

It must not say:

- “RBI approved” or “NPCI certified”;
- “free UPI” or “zero cost UPI”;
- “live bank settlement” or “real money enabled”;
- “guaranteed to change Indian fintech”.

Market impact is something users, partners and regulators decide. This system is
a working, independently verifiable foundation for that attempt.
