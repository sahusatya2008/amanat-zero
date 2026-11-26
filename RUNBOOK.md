# SNSX Fin System · Amanat Pay Gateway — sandbox runbook

> **Sandbox only. No real money, no UPI, no bank, no PPI, no lending.**
> Partner accounts are local registrations in a bridge, not bank verification.

## Requirements

- Node.js 22+ (verified on Node 26)
- `tsx` available on PATH (verified v4.22.3)
- No runtime `npm install` needed — the project uses only Node built-ins
  (`node:http`, `node:crypto`, `node:sqlite`)
- Optional type-check only: `npm install --no-save typescript@5.9.3 @types/node@24`
  (both gitignored)

## Run

```bash
cd ~/Documents/amanat
npm start
```

Open:

- Landing page: <http://127.0.0.1:8811/>
- Health: <http://127.0.0.1:8811/health>
- Merchant dashboard: <http://127.0.0.1:8811/gateway>
- **Partner app:** <http://127.0.0.1:8811/partner>
- Operator console: <http://127.0.0.1:8811/admin>
- Hosted checkout: `/pay/<link-slug>` (generated in the merchant dashboard)

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `AMANAT_PORT` | `8811` | Deliberately not NADI's `8000` |
| `AMANAT_HOST` | `127.0.0.1` | Local only |
| `AMANAT_ADMIN_TOKEN` | `sandbox-admin` | Change before any shared use |

The server loads the HTML pages at startup. Restart `npm start` after editing
`public/*.html`.

## Test

```bash
npm test
```

**43/43 tests pass.** Coverage includes canonical JSON + Ed25519 domain
separation, the full mandate → child mandate → attestation → escrow → receipt →
revocation journey, condition failure, caps/idempotency/fee policy, selective
disclosure, browser-generated signatures, UPI Autopay eMandates, signed partner
webhooks, disputes, reconciliation, DPDP withdrawal and the kill switch.

Gateway coverage is built around the strict model:

- partner accounts visible only to the exact same Amanat phone, including phone
  normalisation;
- request → partner accept as the only path to a usable connection;
- partner rejection and requester cancellation;
- partner-boundary checks (one partner cannot decide another's request);
- payment attribution to both accepted connections, receipts and idempotent
  replay;
- blocked payments without an accepted payer or after settlement disconnection;
- accepted-only payouts and partner-app collections/payouts/balance;
- partner PIN hashing/session handling;
- dashboard states, admin records/user detail/balances/activity and the absence
  of any admin accept action;
- legacy phone-entry endpoints returning `410`;
- the full HTTP surface, including `/partner` and the rebuilt `/admin`.

Type-check (optional):

```bash
./node_modules/.bin/tsc --noEmit
```

## Demo the strict lifecycle

The product has five surfaces: landing `/`, merchant dashboard `/gateway`,
partner app `/partner`, hosted checkout `/pay/:slug` and operator console
`/admin`.

### 1. Register the partner account first

Open <http://127.0.0.1:8811/partner> → **Register**.

- Provider: `SNSX Bank` or `Nadi Pay`
- Phone: the phone the Amanat user will register with
- Holder name: the account holder
- PIN: 4–8 digits
- Account ref: optional; defaults to `SNSX-SB-<hash>` or `NADI-PAY-<hash>`

A new database starts with an empty partner registry. Nothing is visible on the
Amanat side until a partner account exists with the same phone.

### 2. Register the merchant with the same phone

Open <http://127.0.0.1:8811/gateway> → **Create account**. Use the **same phone**
as the partner account. Each new account receives `500000` paise of sandbox
credit.

### 3. Request the connection

The dashboard shows only partner accounts registered with the merchant's exact
phone. Select the visible account and **Request connection**. The state becomes
`PENDING`; the merchant has no usable connection yet. There is no phone field,
no demo account and no auto-provisioning.

### 4. Approve in the partner app

In `/partner`, sign in with the provider, phone and PIN. The pending request
shows the Amanat business name, role and masked account ref. Choose **Accept** or
**Reject**.

- **Accept** creates the only usable connection and shows the linked merchant.
- **Reject** ends that request; the merchant sees the rejection and may send a
  fresh request.

### 5. Create and pay a link

Create a payment link in **Payment links** (amount in ₹, product, description,
optional photo, settlement provider, validity and optional rules: `single_use`,
`require_snsx_identity`, `require_nadi_identity`, `max_payments`). The link can
only use a provider for which the merchant has an accepted connection.

Open `/pay/<slug>` in another browser profile and register/sign in as a
**customer**. The payer also needs a partner account registered with the
customer's exact phone, requested and accepted in `/partner`, before paying.
Top-up is available inline if the sandbox balance is low.

### 6. Confirm partner visibility and operator records

The merchant partner account in `/partner` shows:

- the linked Amanat merchant account,
- collections with payer, product and amount,
- the transaction feed,
- payouts received,
- gross/net collected, refunded, payout and balance stats.

The merchant dashboard shows accepted, pending and rejected requests plus
accepted-only payout destinations. Create a sandbox payout, verify the signed
receipt, download the CSV and refund a payment from the dashboard.

`/admin` shows the operator view: overview counters, users, connections,
connection requests, identities, partner accounts, products, customers, links,
payments, settlements, payouts, API keys, webhooks, the event outbox, balances,
activity and user detail. Operators can suspend/reactivate users, cancel pending
requests, disconnect connections and archive partner accounts. There is **no
action that accepts a request on a partner's behalf**.

## What works today

- **SNSX Fin System · Amanat Pay Gateway:** landing page; merchant dashboard with
  overview, transactions, payment links, products, customers, payouts,
  reports/CSV, developers and settings; strict phone-matched account discovery;
  partner request/accept/reject/cancel lifecycle; partner app with approvals,
  linked merchants, collections, payouts, transaction feed and balance; hosted
  checkout; sandbox wallet and ledger; test API keys; HMAC-signed simulated
  webhooks; refunds; public link/receipt verification; rebuilt operator console
- Signed mandates (Ed25519 over canonical JSON), revocation, suspension
- Child mandates with parent/child cap and condition intersection
- Signed attestations and condition evaluation
- Simulated escrow locks, release, cancel, idempotency and replay protection
- Signed, independently verifiable receipts with Merkle-commitment selective
  disclosure
- Seven condition types: invoice hash, delivery, attestation, minimum amount,
  payee allowlist, time window, geofence
- Hash-chained consent and audit ledgers with verification
- Four rail adapters: UPI (0% Amanat platform fee), cards, netbanking, wallets
  (partner fees shown separately)
- UPI Autopay eMandates: narrow-cap derivation, payer-signed activation, pause and
  revoke, one attempt + three retries per sequence, peak-hour deferral
- Signed partner webhooks with id binding, signature verification and event
  deduplication
- Disputes, arbiter decisions, evidence hashes and refunds
- Daily-style reconciliation import, break classification and signed reports
- DPDP readiness: versioned notices, signed consent, withdrawal that suspends
  mandates, rights requests and dual-control closure
- Emergency kill switch that blocks every rail while leaving read/audit surfaces
  available
- Browser workbench: WebCrypto key generation and client-side signing
- Operator console, CSV exports and dual-control override recording

## What does not exist

- Real money, real UPI, real bank settlement
- Live SNSX Bank / Nadi Pay API calls or external app updates (events are queued
  locally only)
- A claim that the real SNSX/Nadi apps have been integrated; the `/partner`
  surface is a local functional bridge, not a live partner integration
- Real KYC, real card storage, PPI, lending, crypto, cross-border transfer
- A container, a public address, production keys or any deployment
- Any change to NADI Pay / SNSX Bank, its port `8000`, DB, repo or hosting
- Any claim of RBI/NPCI approval or Consent Manager registration
- Any zero-fee UPI claim. Public fee wording is **“0% Amanat platform fee on
  UPI”**

All simulated rail references are prefixed `SANDBOX-` and must never be treated
as settlement proof. The database lives at `data/amanat.db` (gitignored).

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Merchant sees no accounts | No partner account exists with that exact phone, or it was archived. Register it in `/partner` first. |
| `PHONE_MISMATCH` | The selected partner account belongs to a different phone. It should not be visible in the UI; do not bypass the API. |
| `REQUEST_PENDING` | One pending request already exists for that provider. Wait for the partner or cancel it. |
| `CONNECTION_EXISTS` | The user already has an accepted connection for that provider. Disconnect it before requesting another. |
| `SETTLEMENT_NOT_CONNECTED` | The merchant has no accepted connection for the link's provider. Create and approve one. |
| `NO_IDENTITY` | The payer has no accepted connection. Request one with their same-phone partner account and approve it. |
| Partner login says no account | Register the partner account first; seeds and self-declared identities no longer authenticate. |
| Page changes do not appear | Restart the server; HTML is read at startup. |
