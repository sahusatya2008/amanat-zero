# Amanat Zero — sandbox API

> Sandbox only. No real money. All rail references start with `SANDBOX-`.

Base URL: `http://127.0.0.1:8811` (configurable with `AMANAT_PORT`).

## Conventions

- JSON request/response bodies.
- Admin endpoints require header `x-admin-token` (default `sandbox-admin`) or `?token=`.
- Errors: `{ "error": { "code": "BAD_SIGNATURE", "message": "..." } }`.
- Every signed object uses **canonical JSON** (recursive key sort) with a domain
  prefix: `DOMAIN + ':' + canonical(fields)`.
- `id = sha256(domainPayload)`; `sig = base64(Ed25519 sign(domainPayload))`.
- `fee_paise` in rail metadata and receipts means **Amanat platform fee only**.
  UPI is `0`. Partner/rail MDR is not simulated and must be disclosed separately
  in any real integration. See
  [`PARTNER_AND_REGULATORY_PLAN.md`](PARTNER_AND_REGULATORY_PLAN.md).

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Status, sandbox flag, chain validity |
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

## SNSX Fin System · Amanat Pay Gateway (closed-loop sandbox)

Pages:

| Path | Purpose |
| --- | --- |
| `/` | Public landing page |
| `/gateway` | Merchant dashboard: overview, transactions, links, products, customers, payouts, reports, developers, settings |
| `/pay/:slug` | Hosted checkout with inline sign-in/signup and signed receipt |
| `/admin` | Operator console, including gateway tables |

User token header: `x-gateway-token`. Obtain it from register/login. Admin
visibility uses the normal `x-admin-token` header.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/gateway/demo-identities` | The four seeded local sandbox SNSX/Nadi identities (public demo list only) |
| `POST` | `/api/gateway/register` | `{phone, name, role: merchant|customer, email?, business_name?}` → `{id, user, token, wallet}` |
| `POST` | `/api/gateway/login` | `{phone}` → existing token |
| `GET` | `/api/gateway/me` | User, wallet, connections, sandbox notice |
| `GET` | `/api/gateway/dashboard` | Role-aware dashboard: onboarding checklist, 14-day series, recent payments, totals |
| `POST` | `/api/gateway/identities/provision` | `{provider, phone, holder_name?, account_ref?}` — add any phone to the local registry (`SELF_DECLARED`) |
| `POST` | `/api/gateway/connect` | `{provider: SNSX_BANK|NADI_PAY, phone, auto_provision?}` — connects; unknown phones are auto-added unless `auto_provision: false` |
| `GET` | `/api/gateway/connections` | Active connections |
| `POST` | `/api/gateway/connections/:id/disconnect` | Remove a local connection |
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
| `POST` | `/api/gateway/links` | Merchant link: `{amount_paise?, product_name?, description?, photo?, product_id?, customer_id?, settlement_provider, conditions?, valid_hours?}` |
| `GET` | `/api/gateway/links` | Merchant's links; customers see open links |
| `GET` | `/api/gateway/links/:slug` | Public hosted-link view (no token) |
| `GET` | `/api/gateway/links/:slug/photo` | Link product photo bytes (no token) |
| `GET` | `/api/gateway/links/:id/verify` | Public verification of the platform link signature (no token) |
| `POST` | `/api/gateway/links/:id/close` | Merchant closes their own link |
| `POST` | `/api/gateway/links/:id/duplicate` | Duplicate a link with a fresh slug |
| `POST` | `/api/gateway/pay` | `{slug, idempotency_key?}` — pay from sandbox wallet |
| `GET` | `/api/gateway/payments` | Payer and merchant history; filters `state`, `provider`, `q`, `limit` |
| `GET` | `/api/gateway/payments/export.csv` | Merchant CSV export |
| `GET` | `/api/gateway/payments/:id/verify` | Public receipt verification (no token) |
| `POST` | `/api/gateway/payments/:id/refund` | Merchant-only sandbox refund |
| `GET` | `/api/gateway/analytics` | Merchant totals, provider split, unique payers |
| `POST` | `/api/gateway/payouts` | `{amount_paise, connection_id}` — sandbox payout debits merchant wallet |
| `GET` | `/api/gateway/payouts` | Merchant payouts |
| `POST` | `/api/gateway/api-keys` | `{label}` → one-time `sk_test_…` secret; only key metadata is stored |
| `GET` | `/api/gateway/api-keys` | Key metadata (never the secret) |
| `POST` | `/api/gateway/api-keys/:id/revoke` | Revoke a test key |
| `GET` | `/api/gateway/webhook-events` | Supported webhook event names |
| `POST` | `/api/gateway/webhooks` | `{url, events}` → one-time `whsec_…` secret |
| `GET` | `/api/gateway/webhooks` | Webhook endpoints |
| `POST` | `/api/gateway/webhooks/:id/simulate` | `{event_type}` → signed simulated delivery, no outbound call |
| `GET` | `/api/gateway/webhooks/:id/deliveries` | Simulated delivery history |
| `GET` | `/api/admin/gateway/overview` | Gateway counters, including self-declared identities |
| `GET` | `/api/admin/gateway/:table` | `users`, `connections`, `identities`, `products`, `customers`, `links`, `payments`, `settlements`, `payouts`, `api-keys`, `webhooks`, `events` |

Gateway rules enforced server-side:

- **The reported identity bug is fixed.** A phone no longer has to be one of the
  four seeds. `connect` auto-adds an unknown phone to `external_identities` as
  `source: SELF_DECLARED`, `verified: 0`. This is a local sandbox registration,
  not bank verification. Send `auto_provision: false` to require a pre-existing
  entry, or use `/identities/provision` explicitly.
- A merchant must have an active connection to the provider chosen for a link.
  A payer must have at least one active connection. Link conditions can require
  a specific provider.
- Payment is local sandbox credit movement: payer wallet debited, merchant
  wallet credited, `gateway_settlements` row marked `SETTLED`, rail reference
  prefixed `SANDBOX-GW-`. No bank, UPI or external app is contacted.
- Link conditions supported: `single_use`, `require_snsx_identity`,
  `require_nadi_identity`, `max_payments` with `limit`.
- Products and customers are merchant-owned. A link may reference a product
  (inheriting amount/name/description/photo) and a customer.
- Payouts are local wallet debits and use `SANDBOX-PAYOUT-` references.
- Test API keys are `sk_test_…`; secrets are returned once and only hashes are
  stored.
- Webhook simulation signs canonical JSON with
  `sha256=HMAC_SHA256(secret, payload)` but performs no network request.
- Every registration, identity event, link, product, customer, payment, payout,
  refund and webhook delivery appends to `gateway_events` (`QUEUED`) for
  `SNSX_FIN_SYSTEM`, `SNSX_BANK_APP` or `NADI_PAY_APP`. Local notifications only.
- The kill switch blocks all gateway payments while leaving reads available.
- Photos are base64 data URLs, max 2 MB, PNG/JPEG/WebP/GIF only.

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
