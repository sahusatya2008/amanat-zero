# Amanat Zero — sandbox runbook

> **Sandbox only. No real money, no UPI, no bank, no PPI, no lending.**

## Requirements

- Node.js 22+ (verified on Node 26)
- `tsx` available on PATH (verified v4.22.3)
- No `npm install` needed — the project uses only Node built-ins (`node:http`, `node:crypto`, `node:sqlite`)

## Run

```bash
cd ~/Documents/amanat
npm start
```

Open:

- Health: <http://127.0.0.1:8811/health>
- Meta + rail fees: <http://127.0.0.1:8811/api/meta>
- Operator console: <http://127.0.0.1:8811/admin>
- **Amanat Pay Gateway console:** <http://127.0.0.1:8811/gateway>
- Hosted payment pages: `/pay/<link-slug>` (generated in the gateway console)

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `AMANAT_PORT` | `8811` | Deliberately not NADI's `8000` |
| `AMANAT_HOST` | `127.0.0.1` | Local only |
| `AMANAT_ADMIN_TOKEN` | `sandbox-admin` | Change before any shared use |

## Test

```bash
npm test
```

Covers (**20 tests**): canonical JSON + Ed25519 domain separation, the full mandate →
child mandate → attestation → escrow → receipt → revocation journey, condition
failure, caps/idempotency/zero-platform-fee policy, the HTTP surface, selective
disclosure, extra condition types, browser-generated signatures, UPI Autopay
eMandate lifecycle and retry/peak-hour rules, signed partner webhooks, dispute
arbitration and refunds, signed reconciliation reports, DPDP consent withdrawal
and kill-switch enforcement, plus the full gateway journey (register → connect →
link → pay → verify → admin outbox), identity restrictions, link rules,
insufficient funds, refunds, photo validation and public verification.

## One-click full journey

In the console, click **Run full demo journey**, or:

```bash
curl -s -X POST http://127.0.0.1:8811/api/demo/run \\
  -H 'content-type: application/json' -d '{}'
```

The demo generates fresh Ed25519 keys, registers actors, creates a root mandate
and an agent child mandate, signs two attestations, locks funds in simulated
escrow, releases them into a signed receipt, revokes the child mandate, and
proves the next charge is declined. It also verifies both hash chains.

## Amanat Pay Gateway — how to demo it

1. Open <http://127.0.0.1:8811/gateway> and register a **merchant**. Each new
   account receives `500000` paise of sandbox credit.
2. Click **Show sandbox identities**, then connect the merchant to a matching
   SNSX Bank or Nadi Pay local identity by phone (for example
   `+919900000002` for SNSX, `+919910000002` for Nadi).
3. Create a payment link: amount in ₹, product name, description, optional photo,
   settlement provider, validity and optional rules (`single_use`,
   `require_snsx_identity`, `require_nadi_identity`, `max_payments`).
4. Open the generated `/pay/<slug>` link in another browser profile. Register a
   **customer**, connect a sandbox identity, and pay. Only connected
   SNSX/Nadi sandbox users can pay.
5. Verify the receipt from the public `/api/gateway/payments/:id/verify` link,
   refund from the merchant console, and watch users, connections, links,
   payments, settlements and the partner-app event outbox appear in `/admin`.

Seed sandbox identities:

| Provider | Phone | Local account ref |
| --- | --- | --- |
| SNSX Bank | `+919900000001` | `SNSX-SB-000001` |
| SNSX Bank | `+919900000002` | `SNSX-SB-000002` |
| Nadi Pay | `+919910000001` | `NADI-PAY-000001` |
| Nadi Pay | `+919910000002` | `NADI-PAY-000002` |

## What works today

- **Amanat Pay Gateway:** self-registration, sandbox wallet and ledger, phone-matched SNSX/Nadi identity connections, payment links with optional photo, hosted payment pages, merchant analytics, refunds, publicly verifiable receipts, admin visibility and a local partner-app event outbox
- Signed mandates (Ed25519 over canonical JSON), revocation, suspension
- Child mandates with parent/child cap and condition intersection
- Signed attestations and condition evaluation
- Simulated escrow locks, release, cancel, idempotency and replay protection
- Signed, independently verifiable receipts with Merkle-commitment selective disclosure
- Seven condition types: invoice hash, delivery, attestation, minimum amount, payee allowlist, time window, geofence
- Hash-chained consent and audit ledgers with verification
- Four rail adapters: UPI (0% Amanat platform fee), cards, netbanking, wallets (partner fees shown separately)
- UPI Autopay eMandates: narrow-cap derivation, payer-signed activation/pause/revoke, one attempt + three retries per sequence, 10:00–13:00 and 17:00–21:30 IST peak-hour deferral
- Signed partner webhooks with id binding, signature verification and event deduplication
- Disputes: signed opening, arbiter-signed REFUND/RELEASE/REJECT decisions, evidence-bundle hash
- Daily-style reconciliation import, break classification and platform-signed reports
- DPDP readiness: versioned notices, signed consent, one-action withdrawal that suspends mandates, rights requests and dual-control closure
- Emergency kill switch that blocks every rail while leaving read/audit surfaces available
- Browser workbench: WebCrypto key generation and client-side signing across all flows
- Operator console, CSV exports (including eMandates, disputes, reconciliation and consents), dual-control override recording

## What does not exist

- Real money, real UPI, real bank settlement
- Live SNSX Bank / Nadi Pay API calls or external app updates (events are queued locally only)
- Real KYC, real card storage, PPI, lending, crypto, cross-border transfer
- A container, a public address, production keys or any deployment
- Any change to NADI Pay / SNSX Bank, its port `8000`, DB, repo or hosting
- Any claim of RBI/NPCI approval or Consent Manager registration

All simulated rail references are prefixed `SANDBOX-` and must never be treated
as settlement proof. The database lives at `data/amanat.db` (gitignored).
