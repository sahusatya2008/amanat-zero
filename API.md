# SNSX Fin System · Amanat Pay Gateway — sandbox API

> Sandbox only. No real money. All rail references start with `SANDBOX-`.
> With `NADI_INTEGRATION_URL` + `NADI_INTEGRATION_KEY` set, account records and
> app approvals come from the local Nadi Admin dev instance and the SNSX Bank /
> Nadi Pay Android apps. Payouts remain local Amanat ledger entries.

Base URL: `http://127.0.0.1:8811` (configurable with `AMANAT_PORT`).

## Conventions

- JSON request/response bodies.
- Admin endpoints require header `x-admin-token` (default `sandbox-admin`) or
  `?token=`.
- Gateway user endpoints require `x-gateway-token` or `?token=`.
- Partner-app endpoints require `x-partner-token` or `?partner_token=`.
- Errors: `{ "error": { "code": "BAD_SIGNATURE", "message": "..." } }`.
- Every signed object uses **canonical JSON** (recursive key sort) with a domain
  prefix: `DOMAIN + ':' + canonical(fields)`.
- `id = sha256(domainPayload)`; `sig = base64(Ed25519 sign(domainPayload))`.
- `fee_paise` in rail metadata and receipts means **Amanat platform fee only**.
  UPI is `0`. Partner/rail MDR is not simulated and must be disclosed separately
  in any real integration. See
  [`PARTNER_AND_REGULATORY_PLAN.md`](PARTNER_AND_REGULATORY_PLAN.md).

## Pages

| Path | Purpose |
| --- | --- |
| `/` | Public landing page and sandbox boundaries |
| `/gateway` | Merchant dashboard: overview, transactions, links, products, customers, payouts, reports, developers, settings |
| `/partner` | Partner-app bridge: register/login, approval queue, linked accounts, collections, payouts, balance |
| `/pay/:slug` | Hosted checkout with strict phone-matched account selection, approval state and signed receipt |
| `/admin` | Rebuilt operator console with users, records, activities, connections, balances, tracking and controls |

## Core signed-mandate API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Status, sandbox flag, partner-integration mode, chain validity |
| `GET` | `/api/meta` | Name, fee policy, rail list |
| `GET` | `/api/rails` | Rail metadata, including UPI `fee_paise: 0` |
| `POST` | `/api/demo/run` | Full signed journey with fresh keys |
| `POST` | `/api/principals` | Register `{id, type, public_key, trust_domain?}` |
| `GET` | `/api/principals/:id` | Principal detail |
| `POST` | `/api/mandates` | Create a signed root mandate |
| `GET` | `/api/mandates` | List mandates |
| `GET` | `/api/mandates/:id` | Mandate detail with parsed object |
| `POST` | `/api/mandates/:id/children` | Create signed child mandate |
| `POST` | `/api/mandates/:id/suspend` | Suspend (`{actor}`) |
| `POST` | `/api/mandates/:id/resume` | Resume (`{actor}`) |
| `POST` | `/api/mandates/:id/revoke` | Signed revocation |
| `POST` | `/api/attestations` | Register signed attestation |
| `GET` | `/api/attestations/:id` | Attestation detail |
| `POST` | `/api/charges` | Signed charge attempt |
| `GET` | `/api/charges/:id` | Decision, lock, settlement, receipt |
| `GET` | `/api/locks/:id` | Lock detail |
| `POST` | `/api/locks/:id/release` | Release active lock |
| `POST` | `/api/locks/:id/cancel` | Cancel active lock |
| `GET` | `/api/settlements/:id` | Settlement detail |
| `GET` | `/api/receipts` | Receipt list |
| `GET` | `/api/receipts/:id/verify` | Verify server signature on receipt |
| `POST` | `/api/receipts/:id/disclose` | `{reveal: string[], holder: string}` |
| `GET` | `/api/disclosures` | Disclosure list |
| `GET` | `/api/disclosures/:id/verify` | Verify signature, Merkle paths, receipt binding |
| `GET` | `/api/consent-events?limit=` | Hash-chained consent ledger |
| `POST` | `/api/emandates` | Create payer-signed UPI eMandate request |
| `GET` | `/api/emandates` | List eMandates |
| `GET` | `/api/emandates/:id` | eMandate detail with parsed scope |
| `POST` | `/api/emandates/:id/state` | Payer-signed ACTIVE/PAUSED/REVOKED/EXPIRED transition |
| `POST` | `/api/webhooks/partner` | Signed, deduplicated partner webhook |
| `POST` | `/api/disputes` | Open signed dispute against a settlement |
| `GET` | `/api/disputes` | List disputes |
| `GET` | `/api/disputes/:id` | Dispute detail |
| `POST` | `/api/disputes/:id/decide` | Arbiter-signed REFUND/RELEASE/REJECT |
| `POST` | `/api/reconciliation` | `{period, partner_lines}` → signed report |
| `GET` | `/api/reconciliation` | List reconciliation reports |
| `GET` | `/api/reconciliation/:id` | Report with classified breaks |
| `GET` | `/api/reconciliation/:id/verify` | Verify report hash and platform signature |
| `POST` | `/api/privacy/notices` | Publish versioned DPDP notice |
| `GET` | `/api/privacy/notices` | List notices |
| `POST` | `/api/privacy/consents` | Record payer-signed consent |
| `POST` | `/api/privacy/consents/:id/withdraw` | Signed withdrawal; suspends mandates and eMandates |
| `POST` | `/api/privacy/rights` | Signed ACCESS/CORRECTION/ERASURE/NOMINATION/GRIEVANCE request |
| `GET` | `/api/privacy/rights` | List rights requests |
| `POST` | `/api/privacy/rights/:id/close` | Admin dual-control closure |
| `GET` | `/api/admin/overview` | Counters and totals |
| `GET` | `/api/admin/mandates` | Admin mandate list |
| `GET` | `/api/admin/charges` | Admin charge list |
| `GET` | `/api/admin/locks` | Admin lock list |
| `GET` | `/api/admin/attestations` | Admin attestation list |
| `GET` | `/api/admin/receipts` | Admin receipt list |
| `GET` | `/api/admin/disclosures` | Admin disclosure list |
| `GET` | `/api/admin/consent-ledger` | Full consent chain |
| `GET` | `/api/admin/audit` | Full audit chain |
| `GET` | `/api/admin/chains` | Verify both hash chains |
| `GET` | `/api/admin/emandates` | Admin eMandate list |
| `GET` | `/api/admin/disputes` | Admin dispute list |
| `GET` | `/api/admin/reconciliation` | Admin reconciliation list |
| `GET` | `/api/admin/privacy` | DPDP counters |
| `GET` | `/api/admin/security` | Kill-switch state and peak-hour policy |
| `POST` | `/api/admin/kill-switch` | `{on: boolean, actor}` |
| `GET` | `/api/admin/export/:type` | CSV: `mandates`, `charges`, `receipts`, `emandates`, `disputes`, `reconciliation`, `privacy`, `audit` |
| `POST` | `/api/admin/override` | Records dual-control approvals; moves no funds |

## Amanat Pay Gateway — users and strict connections

User token header: `x-gateway-token`.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/gateway/register` | `{phone, name, role: merchant\|customer, email?, business_name?}` → `{id, user, token, wallet}`. New users receive 500000 paise of sandbox credit. |
| `POST` | `/api/gateway/login` | `{phone}` → existing token |
| `GET` | `/api/gateway/me` | User, wallet, accepted connections, connection requests and phone-matched available accounts |
| `GET` | `/api/gateway/dashboard` | Role-aware dashboard: onboarding, 14-day series, recent payments, connection summary and accepted-only payout destinations |
| `GET` | `/api/gateway/available-accounts` | Partner accounts whose registered phone **exactly equals** the signed-in user's phone. Each row reports `state`: `AVAILABLE`, `PENDING`, `CONNECTED`, `REJECTED` or `BLOCKED`, plus masking and decision fields. |
| `GET` | `/api/gateway/connection-requests` | The user's request history |
| `POST` | `/api/gateway/connection-requests` | `{external_id, note?}` → `PENDING` request for a same-phone account. Errors: `ACCOUNT_NOT_FOUND`, `PHONE_MISMATCH`, `CONNECTION_EXISTS`, `REQUEST_PENDING`. |
| `POST` | `/api/gateway/connection-requests/:id/cancel` | Cancel the user's own pending request |
| `GET` | `/api/gateway/connections` | Accepted `ACTIVE` connections only |
| `POST` | `/api/gateway/connections/:id/disconnect` | Disconnect an accepted connection |
| `POST` | `/api/gateway/identities/provision` | **Disabled** — HTTP `410`, `PHONE_ENTRY_DISABLED` |
| `POST` | `/api/gateway/connect` | **Disabled** — HTTP `410`, `PHONE_ENTRY_DISABLED`. `/api/gateway/demo-identities` is removed (`404`). |

## Nadi Admin integration

Enabled only when both `NADI_INTEGRATION_URL` and `NADI_INTEGRATION_KEY` are
present. The key is sent as `x-amanat-key` on server-to-server calls and must
never be committed. Identity routes sync Nadi first and fail closed (`503`) if
the registry is unreachable.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/gateway/me` | Includes `integration` mode and sync status; mirrors accounts/request state before responding |
| `GET` | `/api/gateway/available-accounts` | Only `NADI_ADMIN` accounts with matching final-ten-digit phone |
| `POST` | `/api/gateway/connection-requests` | Creates the request in Nadi Admin, addressed to the SNSX Bank / Nadi Pay app only |
| `POST` | `/api/gateway/connection-requests/:id/cancel` | Cancels the app-side request first, then the local request |
| `POST` | `/api/gateway/connections/:id/disconnect` | Revokes the app-side link first, then disconnects locally |

On the Nadi Admin side (separate service, key-protected):

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/amanat/integration/health` | Registry health and counters |
| `GET` | `/api/amanat/integration/accounts?phone=…` | Active SNSX Bank accounts and Nadi wallet for the final ten phone digits |
| `POST` | `/api/amanat/integration/link-requests` | Create an idempotent request for the owning Android app |
| `GET` | `/api/amanat/integration/link-requests?amanatUserId=…` | Amanat's view of request/link status |
| `POST` | `/api/amanat/integration/link-requests/:id/cancel` | Amanat cancellation |
| `POST` | `/api/amanat/integration/link-requests/:id/revoke` | Amanat revocation |
| `GET` | `/api/amanat/requests?provider=…` | Android app queue, authenticated by Nadi session |
| `POST` | `/api/amanat/requests/:id/decide` | Android app accepts/rejects; only the account holder may decide |
| `POST` | `/api/amanat/requests/:id/revoke` | Android app revokes its link |

There is no web approval endpoint in this mode.

## Partner app bridge (test/fallback only)

When integration is disabled, the local bridge below still works for tests.
While integration is enabled, `/partner` and every `/api/partner/*` route return
HTTP `410 PARTNER_WEB_RETIRED`.

Partner accounts are local registrations in the sandbox SNSX/Nadi bridge. They
are not a live bank integration and are not bank-verified identities.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/partner/register` | `{provider: SNSX_BANK\|NADI_PAY, phone, holder_name, pin (4–8 digits), account_ref?}` → `{token: ptok_…, account}`. Duplicate active provider+phone returns `PARTNER_ACCOUNT_EXISTS`. |
| `POST` | `/api/partner/login` | `{provider, phone, pin}` → fresh `ptok_` session token |
| `GET` | `/api/partner/me` | Account, linked merchants, pending requests, request history, collections, payouts, transaction feed and balance stats |
| `POST` | `/api/partner/logout` | Invalidate the current `ptok_` session |
| `POST` | `/api/partner/requests/:id/accept` | Accept a request addressed to this partner account; creates the only usable connection |
| `POST` | `/api/partner/requests/:id/reject` | `{reason?}` — reject a request; no connection is created |

Partner views include the Amanat user's name, business name, masked phone, role,
KYC state and sandbox wallet balance for accepted links. Collections show the
payment, product, payer, amount and settlement state. Payouts show the merchant,
amount, reference and state. PINs are stored as scrypt hashes; only one active
`partner_token` session exists per account.

## Wallet, products, customers, links, payments

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/gateway/topup` | `{amount_paise}` sandbox credits (1–1,000,000) |
| `GET` | `/api/gateway/ledger` | Wallet ledger for the signed-in user |
| `POST` | `/api/gateway/products` | Merchant product: `{name, amount_paise, description?, photo?}` |
| `GET` | `/api/gateway/products` | Merchant products |
| `GET` | `/api/gateway/products/:id` | Product detail |
| `GET` | `/api/gateway/products/:id/photo` | Product photo bytes (no token) |
| `POST` | `/api/gateway/products/:id/archive` | Archive a product |
| `POST` | `/api/gateway/customers` | Merchant customer: `{name, phone?, email?, notes?}` |
| `GET` | `/api/gateway/customers` | Merchant customers |
| `GET` | `/api/gateway/customers/:id` | Customer detail with payments and total paid |
| `POST` | `/api/gateway/links` | Merchant link: `{amount_paise?, product_name?, description?, photo?, product_id?, customer_id?, settlement_provider, conditions?, valid_hours?}`. Requires an accepted settlement connection for that provider. |
| `GET` | `/api/gateway/links` | Merchant's own links; customers see only links bound to them or already paid by them. No all-links registry is exposed. |
| `GET` | `/api/gateway/links/:slug` | Public hosted-link view (no token), including `payment_modes` and signed `qr_payload` |
| `GET` | `/api/gateway/links/:slug/qr.svg` | Locally rendered QR SVG (no token, cached). Add `?intent=<id>&token=<pollingToken>` for the live QR bound to a checkout intent; the app settles that same reference with notes. |
| `GET` | `/api/gateway/links/:slug/photo` | Link product photo bytes (no token) |
| `GET` | `/api/gateway/links/:id/verify` | Public verification of the platform link signature (no token) |
| `POST` | `/api/gateway/links/:id/close` | Merchant closes their own link |
| `POST` | `/api/gateway/links/:id/duplicate` | Duplicate a link with a fresh slug |
| `POST` | `/api/gateway/pay` | `{slug, connection_id?, idempotency_key?}` — legacy sandbox-wallet pay from the payer's accepted connection. Any non-owner role may pay; the link owner and a customer-bound link's outsider are blocked. |

### Hosted checkout intents (public, no dashboard token)

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/gateway/checkout/intents` | `{slug, mode: SNSX_BANK\|NADI_PAY\|QR, phone, payer_name?, spin?, note_ids?, idempotency_key}`. Creates a guest-capable intent; sPIN only starts the bank flow, and the banking PIN is entered only in the SNSX Bank app. `NADI_PAY` requires note IDs; `QR` may omit them and instead returns a live QR whose intent the Nadi app settles with notes (online or after offline sync). Change note IDs are returned by Nadi. |
| `GET` | `/api/gateway/checkout/intents/:id?token=<pollingToken>` | Reads state only (`PENDING_APPROVAL`, `SETTLED`, `FAILED`, `CANCELLED`); refreshes the app decision. The polling token is not a dashboard credential. |
| `POST` | `/api/gateway/checkout/intents/:id/cancel` | `{token}` cancels a pending intent. No web endpoint can approve or accept. |
| `GET` | `/api/admin/gateway/checkout-intents` | Operator-only, read-only intent tracking with masked phone and no polling tokens. |
| `GET` | `/api/gateway/payments` | Payer and merchant history; filters `state`, `provider`, `q`, `limit` |
| `GET` | `/api/gateway/payments/export.csv` | Merchant CSV export |
| `GET` | `/api/gateway/payments/:id/verify` | Public receipt verification (no token) |
| `POST` | `/api/gateway/payments/:id/refund` | Merchant-only sandbox refund |
| `GET` | `/api/gateway/analytics` | Merchant totals, provider split, unique payers |
| `POST` | `/api/gateway/payouts` | `{amount_paise, connection_id}` — payout only to an accepted connection |
| `GET` | `/api/gateway/payouts` | Merchant payouts, with partner attribution |
| `POST` | `/api/gateway/api-keys` | `{label}` → one-time `sk_test_…` secret; only key metadata is stored |
| `GET` | `/api/gateway/api-keys` | Key metadata (never the secret) |
| `POST` | `/api/gateway/api-keys/:id/revoke` | Revoke a test key |
| `GET` | `/api/gateway/webhook-events` | Supported webhook event names |
| `POST` | `/api/gateway/webhooks` | `{url, events}` → one-time `whsec_…` secret |
| `GET` | `/api/gateway/webhooks` | Webhook endpoints |
| `POST` | `/api/gateway/webhooks/:id/simulate` | `{event_type}` → signed simulated delivery, no outbound call |
| `GET` | `/api/gateway/webhooks/:id/deliveries` | Simulated delivery history |

## Operator console API

All admin routes require `x-admin-token` (or `?token=`).

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/gateway/overview` | Counters for users, partner accounts, archived/legacy identities, connections, request states, products, links, payments, wallets, keys, webhooks and queued events |
| `GET` | `/api/admin/gateway/users` | User records (no tokens) |
| `GET` | `/api/admin/gateway/users/:id` | User detail: wallet, connections, request history, matching partner accounts, payments, payouts, ledger and audit |
| `GET` | `/api/admin/gateway/connections` | Accepted connections with partner attribution |
| `GET` | `/api/admin/gateway/connection-requests` | Full request history with user and partner account refs |
| `GET` | `/api/admin/gateway/identities` | All identity rows |
| `GET` | `/api/admin/gateway/partner-accounts` | Partner registry (never PIN hashes or session tokens) |
| `GET` | `/api/admin/gateway/products` | Products |
| `GET` | `/api/admin/gateway/customers` | Customers |
| `GET` | `/api/admin/gateway/links` | Payment links with settlement attribution |
| `GET` | `/api/admin/gateway/payments` | Payments with both connection IDs and settlement refs |
| `GET` | `/api/admin/gateway/settlements` | Settlements |
| `GET` | `/api/admin/gateway/payouts` | Payouts |
| `GET` | `/api/admin/gateway/api-keys` | Key metadata |
| `GET` | `/api/admin/gateway/webhooks` | Webhook endpoints |
| `GET` | `/api/admin/gateway/events` | Partner-app event outbox |
| `GET` | `/api/admin/gateway/balances` | Per-user wallet and payout totals (no tokens) |
| `GET` | `/api/admin/gateway/activity?limit=` | Audit-chain activity feed |
| `POST` | `/api/admin/gateway/actions/suspend-user` | `{user_id, actor?, reason?}` — suspends the user, disconnects connections and cancels pending requests |
| `POST` | `/api/admin/gateway/actions/reactivate-user` | `{user_id, actor?}` |
| `POST` | `/api/admin/gateway/actions/cancel-request` | `{request_id, actor?, reason?}` — pending only |
| `POST` | `/api/admin/gateway/actions/disconnect-connection` | `{connection_id, actor?}` |
| `POST` | `/api/admin/gateway/actions/archive-partner-account` | `{external_id, actor?}` — archives the account, disconnects connections and cancels pending requests |

There is deliberately **no admin accept-request action**. Only the partner app
can accept a connection request; an operator attempt returns `UNKNOWN_ACTION`.

## Gateway rules enforced server-side

- **Strict phone matching.** `available-accounts` and
  `POST /connection-requests` compare the normalised registered phone. A
  mismatch returns `PHONE_MISMATCH`, even when the caller knows the account ID.
- **Partner approval is mandatory.** A request is `PENDING` until the partner app
  accepts or rejects it. Only acceptance writes an `ACTIVE` connection.
- **One connection per provider.** One accepted connection or one pending
  request per provider per user; other same-provider accounts show `BLOCKED`.
- **Payment requires both sides.** The payer must have an accepted connection
  (optionally the one passed as `connection_id`), and the link's settlement
  provider must still have an accepted merchant connection. Payments record
  `payer_connection_id` and `merchant_connection_id`; the settlement records the
  merchant `connection_id` and partner `external_id`.
- **Payouts require an accepted connection.** The connection must belong to the
  merchant, be `ACTIVE`, and match the requested amount against the sandbox
  wallet. Payouts record partner `external_id` and masked account ref.
- **Idempotency.** `idempotency_key` is scoped per payer; a replay returns the
  original payment with `replayed: true`.
- **Sandbox wallet movement only.** Payer wallet debited, merchant wallet
  credited, `gateway_settlements` marked `SETTLED`, rail refs prefixed
  `SANDBOX-GW-`; payouts use `SANDBOX-PAYOUT-`. No bank, UPI or external app is
  contacted.
- **Link conditions:** `single_use`, `require_snsx_identity`,
  `require_nadi_identity`, `max_payments` with `limit`.
- **Products and customers** are merchant-owned. A link may reference a product
  (inheriting amount/name/description/photo) and a customer.
- **Test API keys** are `sk_test_…`; secrets are returned once and only hashes are
  stored.
- **Webhook simulation** signs canonical JSON with
  `sha256=HMAC_SHA256(secret, payload)` but performs no network request.
- **Event outbox.** Registrations, partner decisions, links, payments, refunds,
  payouts and webhook deliveries append to `gateway_events` (`QUEUED`) for
  `SNSX_FIN_SYSTEM`, `SNSX_BANK_APP` or `NADI_PAY_APP`. Local notifications
  only.
- **Kill switch** blocks all gateway payments while leaving reads available.
- **Photos** are base64 data URLs, max 2 MB, PNG/JPEG/WebP/GIF only.

## Signed payload fields

**Mandate** (`AMANAT-MANDATE-v1`): `v, kind, payer, agent_id, parent_id,
payee_scope, per_txn_cap_paise, total_cap_paise, valid_until, conditions,
delegable, version, nonce, created_at`. `id` and `sig` are sent alongside but
excluded from the signed fields.

**Child mandate**: same fields, with `parent_id` and `agent_id` set. The server
enforces the intersection of parent and child caps, scope, expiry and conditions.

**Attestation** (`AMANAT-ATTEST-v1`): `v, kind, attestor_id, claim_type,
subject_ref, payload, created_at, nonce`.

**Charge** (`AMANAT-CHARGE-v1`): `mandate_id, amount_paise, payee, rail,
invoice_hash, nonce, idempotency_key`. Signed by the payer for a root mandate or
by the agent for a child mandate.

**Revocation** (`AMANAT-REVOKE-v1`): `mandate_id, nonce, created_at, revoked_by`.

**Charge extras** (`AMANAT-CHARGE-v1`): optional `sequence_num` and
`user_initiated` are signed when present. `hold` is transport-only and never
signed. Without an eMandate, charges proceed as before.

**eMandate create** (`AMANAT-EMANDATE-v1`): `action: 'CREATE', mandate_id,
amount_cap_paise, valid_until, frequency, nonce, created_at`. Server derives the
payee scope from the parent mandate and issues a `SANDBOX-EMANDATE-` reference.

**eMandate state** (`AMANAT-EMANDATE-v1`): `action: 'STATE', emandate_id, state,
nonce, created_at, actor`. `ACTIVE` means simulated UPI-app AFA has completed.

**Partner webhook** (`AMANAT-WEBHOOK-v1`): `id = hashId(domain,
{event_type, payload, signer, received_at})`; signature covers
`{id, event_type, payload, signer, received_at}`. Event id is deduplicated.

**Dispute** (`AMANAT-DISPUTE-v1`): open `{settlement_id, opened_by, reason,
nonce, created_at}`; decide `{dispute_id, decision, decided_by, reason, nonce,
created_at}`. Decider must be a registered attestor with `trust_domain: 'arbiter'`.

**Privacy** (`AMANAT-PRIVACY-v1`): consent `{principal_id, notice_id, purposes,
nonce, created_at}`; withdrawal `{consent_id, principal_id, nonce, created_at}`;
rights `{principal_id, request_type, details, nonce, created_at}`.

## Condition types

| Type | Behaviour |
| --- | --- |
| `invoice_hash_match` | Signed attestation payload `hash` must equal `invoice_hash` |
| `delivery_confirmation` | Attestation `subject_ref` must equal `invoice_hash` |
| `attestation_required` | A signed attestation of `claim_type` must be supplied |
| `min_amount` | Charge amount must be at least `min_paise` |
| `payee_allowlist` | Payee must appear in `allowed` |
| `time_window` | `now` must fall between `start_ms` and `end_ms` |
| `geo_fence` | Attestation payload `lat/lng` must be within `radius_m` of condition `lat/lng` |

## Selective disclosure

Receipt fields are committed to a Merkle root. A disclosure reveals chosen
fields with their sibling paths, signed by the platform. Verification checks:

1. the platform signature on the disclosure statement,
2. each revealed field's Merkle path against `commitment_root`,
3. that `commitment_root` equals the root recomputed from the original receipt.

A verifier learns only the disclosed fields — for example, that payment used
UPI — without seeing the amount or counterparty.

## Browser signing

`public/admin.html` generates Ed25519 keys with WebCrypto, exports SPKI/PKCS8
base64, and signs the same canonical payloads. The test suite proves a
browser-generated mandate, attestation and charge are accepted by the server.
