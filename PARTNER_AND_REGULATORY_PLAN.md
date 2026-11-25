# Amanat Zero — Partner & Regulatory Implementation Plan

> **Copyright © 2026 Satya Narayan Sahu. All rights reserved. No license granted.**
>
> **Status:** engineering/planning document. **Not legal advice.** No RBI/NPCI
> approval, licence, partner agreement or real-money capability is claimed.
>
> **As of:** 25 November 2026. Regulatory positions change; re-verify every
> source and exact circular text before publication or contracting.

---

## 1. Decision in one paragraph

Amanat will **not** become a payment aggregator at launch. It will remain a
**technology/PG-style rules engine**: signed mandates, child mandates,
attestations, condition evaluation, receipts and audit — with **no custody of
funds**. A regulated bank/PA partner will hold escrow, execute UPI/Autopay and
settle merchants. One UPI integration through that partner gives reach across
the UPI ecosystem; Amanat does not integrate 100 banks separately. Real money
starts only after partner contracts, legal review, security gates and any
required approvals.

### 1.1 Mandatory fee-wording correction

NPCI has notified an MDR framework for **select UPI Person-to-Merchant (P2M)**
transactions above ₹2,000 (0.4%, capped at ₹300 for transactions of ₹75,000 and
above), but implementation was deferred on 13 October 2026 to “immediately post
Diwali on a date to be notified separately”. As of the date of this document no
confirmed implementation date was found in the reviewed NPCI material.

Therefore the only safe public claim is:

> **“0% Amanat platform fee on UPI payments.”**

Do **not** say “UPI is free”, “zero cost UPI” or “zero fee forever”. If a
partner/rail MDR applies, it must be displayed before the payer signs the
mandate or approves the charge, and the contract must state who bears it.
See source register [S4] and [S5].

---

## 2. Regulatory posture

### 2.1 Why the PG boundary is the launch boundary

RBI’s Master Direction on Regulation of Payment Aggregator (PA), issued
15 September 2025 and **updated as on 11 November 2026**, defines:

- **PA** as an entity that aggregates customer payments to merchants and
  **subsequently settles the collected funds** to those merchants [S1].
- **PG** as an entity that provides technology infrastructure to route and
  facilitate payment processing **without any involvement in handling of funds**
  [S1].
- Paragraph 10(g) explicitly says a PG as defined in 4(j) **does not fall within
  the scope** of the PA Master Direction, though baseline technology
  recommendations are encouraged [S1].

Amanat’s design must stay inside that carve-out:

| Amanat may do | Amanat must not do |
| --- | --- |
| Sign, verify and store mandate rules | Receive or hold payer funds |
| Route signed instructions to a partner | Operate an escrow account in its own name |
| Evaluate attestations and conditions | Promise or perform merchant settlement |
| Issue signed receipts and audit evidence | Store UPI PIN, card PAN/CVV or card data |
| Display rail/partner fees | Decide unilaterally to move money after revocation |

If Amanat ever handles funds, it becomes a non-bank PA and must seek RBI
authorisation through **Pravaah** [S1]. Banks do not need separate PA
authorisation to carry on PA business [S1].

### 2.2 Non-bank PA threshold (future route only)

If the company later chooses to become a PA:

- Indian company under the Companies Act, 2013; MoA must cover PA activity.
- Minimum net worth **₹15 crore at application**, rising to **₹25 crore by the
  end of the third financial year** after authorisation; maintained ongoing.
- Statutory auditor net-worth certificate; fit-and-proper declarations.
- CKYCR-based merchant due diligence, CPV/OVD where applicable, FIU-IND
  registration and transaction monitoring.
- Escrow with a Scheduled Commercial Bank, permitted debits/credits only,
  auditor and banker certificates, quarterly/monthly/annual reporting.
- Annual system/cyber audit by CERT-In empanelled auditors, bi-annual VAPT,
  PCI-DSS/PCI-SSF as applicable, India data storage and incident reporting [S1].

This is a **later strategic option**, not the launch plan.

---

## 3. Target operating model

### 3.1 Recommended Phase 1 structure

```text
Payer / platform / agent
        │ signed mandate + signed charge + attestations
        ▼
Amanat rules engine  (technology / PG-style; no custody)
        │ signed rail instruction + idempotency key
        ▼
Bank or authorised PA partner  (PA + acquiring + escrow)
        │ UPI Autopay debit / IMPS settlement / refunds
        ▼
Merchant / worker / payee
```

The partner is the **source of truth for funds**. Amanat is the source of truth
for **authorisation rules and evidence**.

### 3.2 Responsibility matrix

| Activity | Amanat | Bank/PA partner | Platform/merchant | Attestor |
| --- | --- | --- | --- | --- |
| Payer consent UI and signed mandate | Own | Verify rail-level consent | Integrate | — |
| Merchant KYC / CKYCR | Assist | Own regulatory duty | Provide documents | — |
| UPI eMandate registration | Build request | Execute with UPI app | Facilitate user journey | — |
| Condition evaluation | Own | Do not override | Supply facts | Sign claims |
| Hold funds | Never | Own in escrow | Never | Never |
| Debit / settlement | Instruct only | Execute | Receive | — |
| Receipt signing | Own | Provide settlement ref | Display | Verify |
| Grievance / refunds | Log + route | Own statutory TAT | First-line support | Correct claims |
| Regulatory reports | Supply evidence | File as regulated entity | Supply data | — |

---

## 4. Bank/PA partner checklist

### 4.1 Mandatory diligence

| Area | Questions to answer before signing | Evidence required |
| --- | --- | --- |
| Licence and scope | Is the partner a bank or an RBI-authorised PA? Which category: PA-O/PA-P? Is CoA current? | CoA / RBI listing / Pravaah status |
| UPI capability | Is the partner live on UPI and UPI Autopay? Can it register, pause, resume, revoke and query eMandates? | API spec + sandbox access + UPI member proof |
| Escrow | Can it open/maintain a domestic escrow with an SCB and provide permitted-debit/credit controls? | Escrow policy + bank confirmation |
| Settlement | What are settlement cycles, cut-offs, refund routes and chargeback processes? | Settlement SLA + sample statements |
| Fees/MDR | Who bears NPCI MDR when implemented? How is it disclosed and reconciled? | Written fee schedule + circular acknowledgements |
| KYC/AML | Does it retrieve CKYCR records, do CPV/OVD, monitor transactions and report to FIU-IND? | KYC policy + FIU registration |
| Security | mTLS, signed webhooks, key rotation, HSM/KMS, VAPT, SOC/NOC, incident reporting? | Audit reports + VAPT summary + architecture review |
| Data | Are all payment system data and logs stored in India? Who is processor/fiduciary? | Data-flow map + DPA clauses |
| Grievance | Nodal officer, escalation matrix, TAT for failed transactions and refunds? | Grievance policy + published contact |
| Reporting | Who files monthly transaction stats, quarterly escrow certificates and annual audits? | Reporting calendar + RACI |
| Exit | Can Amanat export its rules/evidence and migrate without partner lock-in? | Exit clause + data portability schedule |

### 4.2 Term-sheet clauses to insist on

1. **No custody by Amanat** — explicit statement that Amanat never receives,
   holds or directs funds for its own account.
2. **Purpose limitation** — partner may use mandate data only to execute and
   reconcile the agreed payment flow.
3. **Signed instruction authority** — only instructions bearing Amanat’s
   current signing key and valid nonce/idempotency key are accepted.
4. **Revocation propagation SLA** — target under 2 seconds for Amanat-side
   blocking; partner confirmation of pause/revoke within an agreed window.
5. **MDR allocation** — who pays NPCI/partner MDR, when it starts, and how it is
   shown to the payer before signing/charge.
6. **Refund and chargeback** — original-instrument refund default; chargeback
   rights unaffected; Amanat logs evidence but does not adjudicate funds.
7. **Audit rights** — Amanat may receive proof of debits/settlements; partner
   may audit Amanat’s rule engine and logs.
8. **Liability caps with carve-outs** — no cap for fraud, custody breach,
   unlawful data processing or unreported security incidents.
9. **Dual control** — no production key rotation, limit change or settlement
   rule change without two distinct approvals.
10. **Regulatory change clause** — if NPCI/RBI changes limits, MDR or timing,
    both parties pause affected flows and re-contract before resuming.
11. **No approval representation** — partner must not market Amanat as RBI/NPCI
    approved.
12. **Termination and portability** — escrow events, receipts and audit history
    remain exportable to the payer/platform.

### 4.3 Walk-away red flags

- Partner asks Amanat to hold, net or pre-fund merchant money.
- Partner cannot produce CoA/regulatory status or current UPI membership.
- Partner asks Amanat to store UPI PIN, PAN, CVV or full card data.
- Partner refuses to state who bears future UPI P2M MDR.
- Partner promises “guaranteed RBI approval” or asks for a licence-fee shortcut.
- Partner will not accept signed webhooks, replay protection or audit rights.
- Data would be processed or stored outside India without legal review.

---

## 5. UPI Autopay / eMandate integration design

### 5.1 Three-layer authority model

| Layer | Object | Purpose | Authority source |
| --- | --- | --- | --- |
| 1 | **Amanat Mandate** | Signed rules: payer, payee scope, caps, expiry, conditions, delegation | Payer’s Ed25519 signature |
| 2 | **UPI eMandate** | Rail-level recurring debit authority registered in a UPI app | UPI AFA/OTP through partner |
| 3 | **Charge attempt** | One signed execution request with nonce, idempotency and attestations | Payer or child-agent signature |

Rule: **Layer 2 must never be broader than Layer 1.** The eMandate amount cap,
validity, frequency and payee/MCC must be less than or equal to the Amanat
mandate’s caps, expiry and scope.

### 5.2 Enrolment sequence

1. Platform/payer builds the Amanat mandate fields and signs canonical JSON.
2. Amanat validates signature, caps, expiry, conditions and payer registration.
3. Amanat derives a **minimal eMandate request** from the signed mandate:
   amount cap, recurrence, validity, payee/MCC and UMN metadata.
4. Partner PSP/bank sends the mandate-registration request to the UPI app.
5. Payer approves with UPI AFA/OTP **inside the UPI app**. Amanat never handles
   the UPI PIN.
6. Partner returns mandate ID/UMN, state (`REGISTERED`/`ACTIVE`) and timestamps.
7. Amanat binds the partner reference to the mandate hash, writes consent and
   audit entries, and exposes the combined authority state.

No real debit occurs in steps 1–7. In sandbox this flow is simulated; the
console must label every reference `SANDBOX-`.

### 5.3 Execution sequence

1. Platform submits `amount_paise`, `payee`, `rail`, `invoice_hash`,
   `attestation_ids`, `nonce` and `idempotency_key`, signed by the payer or
   authorised child agent.
2. Amanat checks: mandate active, parent active, caps, scope, expiry, replay,
   attestation conditions, eMandate state, peak-hour policy and fee disclosure.
3. On approval Amanat creates a logical lock and sends a signed instruction to
   the partner with the same idempotency key.
4. Partner executes the UPI Autopay debit and posts a **signed webhook** with
   UPI reference, status and amount. Amanat verifies signature and deduplicates
   the event ID.
5. On `SUCCESS`, Amanat releases the escrow instruction against the partner
   reference and issues a signed receipt. On `FAILED`/`PENDING`/timeout, the
   lock is cancelled or held for reconciliation; no receipt is issued until
   settlement is confirmed.
6. Revocation immediately blocks new Amanat charges, cancels active local locks
   and sends partner pause/revoke. Parent revocation cascades to children.

### 5.4 NPCI constraints to encode

| Constraint | Implementation requirement | Source |
| --- | --- | --- |
| eMandate is registered by the user in a UPI app | Never claim Amanat can create an eMandate without UPI AFA | [S2] |
| Standard per-transaction cap up to ₹15,000; up to ₹1,000,000 for specified MCCs | Validate amount against the exact current MCC list before instruction; do not infer eligibility from Amanat category strings | [S2], [S3] |
| AFA for mandate registration and first transaction may be combined within limits | Partner flow must expose whether combined AFA was used | [S3] |
| Maximum 1 attempt and 3 retries per mandate per sequence number | Store sequence number + attempt count; never exceed 1+3; backoff with idempotency | [S3] |
| Non-user-initiated APIs restricted during peak hours 10:00–13:00 and 17:00–21:30 | Scheduler must defer AutoPay executions in those windows unless current circular/partner confirms otherwise | [S3] |
| Select P2M UPI MDR framework notified, implementation deferred | Fee engine must show Amanat fee (0) and partner/rail MDR separately; re-check NPCI date at launch | [S4], [S5] |
| Advance debit intimation with merchant, amount, date/time, UMN and reason | Amanat must supply these fields to the partner notification payload | [S3] |

> The UPI consolidated circular is Version 1.0 dated 18 September 2026 [S3].
> Exact MCC lists, retry wording, peak-hour definition and MDR status must be
> confirmed against the current circular and the partner’s NPCI obligations
> before any code is certified.

### 5.5 Data model additions for the real adapter

| Field | Purpose |
| --- | --- |
| `partner_mandate_ref` / `umn` | Bind Amanat mandate to UPI eMandate |
| `partner_mandate_state` | `REGISTERED`, `ACTIVE`, `PAUSED`, `REVOKED`, `EXPIRED` |
| `sequence_num` / `attempt_count` | Enforce 1 attempt + 3 retries per sequence |
| `peak_hour_policy` | Record deferral decision and reason |
| `partner_fee_paise` | MDR/partner fee, separate from `platform_fee_paise` |
| `rail_fee_disclosed_at` | Proof fee was shown before signing/charge |
| `webhook_event_id` / `webhook_sig` | Signed event dedupe and authenticity |
| `reconciliation_status` | `MATCHED`, `BREAK`, `PENDING`, `MANUAL_REVIEW` |

### 5.6 Failure matrix

| Failure | Amanat action | Funds action |
| --- | --- | --- |
| Missing/failed attestation | Decline charge, audit reason | No lock created |
| Parent suspended/revoked | Decline child charge | Active locks cancelled |
| eMandate inactive | Decline and show user re-consent journey | No debit |
| Peak hour | Defer to allowed window; never silently retry | No debit |
| Retry exhausted | Mark `FAILED_RETRY_LIMIT`, alert operator | No duplicate debit |
| Signed webhook mismatch | Quarantine event, dual-control review | No release |
| Duplicate webhook | Dedupe on event ID | No second receipt |
| MDR changed mid-flow | Pause rail, re-disclose fee | No new debits |
| Debit success, settlement missing | Escalate to partner, keep lock `PENDING_SETTLEMENT` | No receipt until confirmed |

---

## 6. Escrow, settlement and reconciliation

### 6.1 State machine

```text
CHARGE_VALIDATED
  → LOCK_INSTRUCTED
  → LOCK_CONFIRMED_BY_PARTNER
  → DEBIT_CONFIRMED
  → RELEASE_INSTRUCTED
  → SETTLED  (receipt signed)

Alternative exits:
  → CANCELLED (condition failure / revocation / timeout)
  → REFUNDED (partner refund to original instrument)
  → DISPUTED (chargeback; evidence exported)
```

Amanat’s current sandbox `ACTIVE → RELEASED/CANCELLED` lock model maps to this
state machine. The real adapter must not mark `SETTLED` until the partner’s
signed settlement confirmation is received.

### 6.2 Escrow controls

- Escrow account belongs to the partner and is with a Scheduled Commercial
  Bank in India; Amanat has no signatory right over it [S1].
- Only permitted credits/debits under RBI’s escrow table are used [S1].
- No cash-on-delivery settlement through Amanat’s rule engine.
- Third-party payee settlement only where the merchant direction and turnover
  conditions in the Master Direction are satisfied [S1].
- Refunds go to the original payment method unless the payer explicitly
  instructs an alternate instrument belonging to the same payer [S1].
- Interest on escrow balances is governed by RBI’s core-portion rules; Amanat
  must not promise interest to users.

### 6.3 Daily reconciliation

1. Import partner escrow/debit/settlement statement (CSV/API).
2. Match on `idempotency_key`, `partner_ref`, amount and rail.
3. Compare Amanat’s expected locks/releases with partner-confirmed movements.
4. Produce exception classes: missing webhook, duplicate debit, amount mismatch,
   fee mismatch, stale lock, orphan settlement, late refund.
5. Sign the reconciliation report hash and append to the audit chain.
6. No automatic write-off: every break needs a named owner and dual-control
   closure.

Target gates before pilot: **100% of money movements matched**, zero duplicate
debits, zero unreconciled settlements older than T+1, and all breaks closed with
evidence.

---

## 7. RBI / IoRS sandbox application outline

### 7.1 Route selection

- **Primary route:** RBI Regulatory Sandbox, on-tap/open cohort. Amanat’s
  dominant feature is digital payments, so RBI is the likely Principal
  Regulator.
- **IoRS route:** use only if the tested product genuinely falls under more
  than one **financial-sector** regulator. IoRS provides a common window for
  hybrid products, with the principal regulator determined by dominant feature
  and relaxations sought [S6]. DPDP/MeitY is a data-protection authority, not
  one of the IoRS financial regulators listed in the FAQ; do not claim IoRS
  jurisdiction just because receipts involve privacy.
- IoRS applications go to `iors@rbi.org.in`, are accepted on-tap, and have no
  application fee; partner sandbox fees may still apply [S6].
- **Successful sandbox exit is not approval.** Developers must still approach
  regulators for authorisations before launch [S6].

### 7.2 Application sections

1. **Executive summary** — Amanat Zero, 0% Amanat platform fee on UPI, signed
   mandates, no custody, partner bank/PA, public-interest thesis.
2. **Product description** — mandate lifecycle, child mandates, attestation
   conditions, revocation, receipts, selective disclosure, audit chain.
3. **Novelty and prior art** — honest statement of what is new (condition-aware
   signed mandate + portable receipt) and what is not (UPI itself).
4. **Regulatory mapping** — PG carve-out [S1], partner PA/bank scope, UPI
   Autopay constraints [S2][S3], DPDP obligations [S7], fee disclosure [S4].
5. **Architecture and data flow** — diagrams, key management, India data
   residency, signed webhooks, escrow boundary, no UPI PIN/card storage.
6. **Relaxations sought** — narrow and specific: capped live-value testing with
   partner escrow, limited user cohort, temporary reporting adaptations. Do
   not request blanket licence exemption.
7. **Risk register** — custody drift, replay/double debit, revocation delay,
   attestor collusion, agent misuse, MDR change, grievance failure, privacy.
8. **Mitigations and kill switch** — hard caps, dual control, idempotency,
   signed events, daily reconciliation, instant pause, legal abort clause.
9. **Test plan** — cohort size, geography, value caps, duration, success
   metrics, complaint handling, incident reporting, daily reconciliation.
10. **Partner evidence** — bank/PA intent letter, UPI/PSP sandbox confirmation,
    escrow commitment, audit/VAPT plan.
11. **DPDP plan** — notice, consent, withdrawal, rights, retention, breach,
    data map, role allocation [S7].
12. **Exit plan** — evidence package, regulator feedback incorporation, and
    explicit statement that launch approvals are still required [S6].

### 7.3 Suggested sandbox test envelope

| Parameter | Proposed limit |
| --- | --- |
| Users | 50–100 consenting adults, employee/internal first |
| Merchants | 1–5 onboarded by partner |
| Per-transaction cap | ₹500 initially, ₹2,000 maximum in later cohort |
| Monthly payer cap | ₹5,000 |
| Duration | 30 days per cohort, extend only with regulator/partner consent |
| Rail | UPI/UPI Autopay sandbox or test VPA only |
| Escrow | Partner bank account only; Amanat never signs on it |
| Monitoring | Daily reconciliation, weekly risk report, immediate incident escalation |
| Exit metrics | Zero double debits, 100% reconciliation, revocation <2s, no P0 incident, all complaints within TAT |

---

## 8. DPDP readiness

### 8.1 Roles and data map

| Data | Likely role | Control |
| --- | --- | --- |
| Payer identity, contact, consent text | Amanat/platform as Data Fiduciary | Notice, consent receipt, withdrawal |
| Merchant KYC/VPA/bank reference | Partner PA/bank as fiduciary; Amanat as processor where relevant | DPA, purpose limitation, India storage |
| Mandate payload and signatures | Amanat | Signed, hash-chained, retention schedule |
| Attestation payloads | Attestor, Amanat processor | Claim minimisation, signature, dispute process |
| Receipt and disclosure | Amanat | User-owned export, selective disclosure |
| Device/IP/log data | Amanat/platform | Security purpose, limited retention |

### 8.2 Build obligations before pilot

- Plain-language notice: purpose, fields, retention, recipients, grievance
  contact and withdrawal method.
- Withdrawal must be as easy as consent: one action signs a revocation, blocks
  new mandates and stops future debits.
- Data Principal rights workflow: access, correction, erasure where applicable,
  nomination and grievance.
- Verifiable consent for children: block under-18 users from mandate creation
  until legal review and parental-consent flow exist.
- Retention and deletion schedule for mandates, attestations, receipts, logs
  and backups.
- Breach response: detect, classify, notify the Board and regulator/affected
  principals as legally required; record in audit chain.
- No cross-border transfer of personal data in Phase 1.

### 8.3 Consent Manager position

The DPDP Rules provide a **registration route** for Consent Managers that meet
the prescribed conditions; they do not make every payment app a registered
Consent Manager [S7]. Amanat’s current signed consent ledger is internal
evidence, **not** a claim to be a registered Consent Manager.

Rule 4 comes into force one year after publication (13 November 2026); the main
Data Fiduciary obligations in Rules 3, 5–16, 22 and 23 come into force eighteen
months after publication (13 May 2027) [S7]. Build to the May 2027 standard now.

---

## 9. Security and audit gates

| Gate | When | Required evidence | Go/no-go |
| --- | --- | --- | --- |
| G0 — current sandbox | Now | Ed25519 canonical signing, replay/nonce, hash chains, 8 passing tests, no real money | Already met for sandbox only |
| G1 — pre-partner | Before integration | Threat model, key management design, secrets policy, SBOM, SAST/DAST, incident plan, data map | No partner API until closed |
| G2 — partner sandbox | Before test VPA | mTLS, signed webhooks, key rotation, event dedupe, rate limits, reconciliation import, dual control | No test debits until closed |
| G3 — limited pilot | Before real users | CERT-In empanelled VAPT, annual security audit plan, PCI scope decision, grievance SLA, BCP/DR, legal opinion | Regulator/partner sign-off |
| G4 — scale | After successful pilot | Quarterly internal + annual external audit reports, bi-annual VAPT, monthly incident reports, RBI reporting readiness | Explicit expansion approval |

Specific controls to add beyond the current sandbox:

- HSM/KMS for server and partner keys; no private keys in application code or
  browser after key registration.
- Signed webhook verification and strict event-ID deduplication.
- Rate limits and anomaly detection for charge attempts and revocations.
- Separation of duties: developer cannot deploy signing keys; operator cannot
  release funds alone.
- Tamper-evident export of consent, audit and reconciliation evidence.
- Kill switch that disables all real rails while leaving the sandbox available.

---

## 10. Staged real-money pilot criteria

| Stage | Scope | Money | Exit criteria |
| --- | --- | --- | --- |
| 0 — sandbox | Local/private repo | None | Tests pass, chains valid, no secrets committed |
| 1 — partner sandbox | Partner test credentials, test VPA | None | Signed webhooks, retries, reconciliation and revocation contract tests pass |
| 2 — closed internal | Employees only, 1 merchant | ₹1–₹10 | 14 days, zero double debits, T+1 reconciliation, kill switch tested |
| 3 — limited external | 100 users, 5 merchants | ₹500/txn, ₹5,000/month | 30 days, 100% reconciliation, complaints within TAT, no P0 incident |
| 4 — controlled production | Partner-approved merchants | Per NPCI/partner limits | Legal/security sign-off, full monitoring, reporting live |
| 5 — scale | Broad rollout | As approved | Regulator/partner approvals where required; MDR wording re-verified |

Every stage requires a written go/no-go record with named owners. Failure of
any safety metric pauses the stage; no automatic promotion.

---

## 11. Immediate 90-day work plan

| Weeks | Deliverable | Owner |
| --- | --- | --- |
| 1–2 | Legal opinion on PG boundary, DPDP roles and fee wording; correct all public docs/UI to “0% Amanat platform fee” | Founder + counsel |
| 1–4 | Partner longlist: banks with UPI/PA capability, authorised non-bank PAs, PSPs with Autopay | Founder |
| 3–6 | NDA + diligence calls; collect CoA, API specs, escrow policy, fee schedule | Founder |
| 4–8 | DPDP data map, notice/consent drafts, retention schedule | Founder + counsel |
| 5–9 | Threat model, key-management design, VAPT scope | Engineering |
| 6–10 | Real-adapter contract tests against partner sandbox; signed webhook and retry logic | Engineering |
| 8–12 | RBI Regulatory Sandbox application draft with partner letters | Founder + counsel |
| 10–12 | Reconciliation import and exception workflow | Engineering |
| 12–13 | Go/no-go review; decide partner, pilot envelope and application submission | Founder |

---

## 12. Source register (checked 25 November 2026)

- **[S1]** RBI, *Master Direction on Regulation of Payment Aggregator (PA)*,
  issued 15 Sep 2025, updated as on 11 Nov 2026:
  <https://rbi.org.in/scripts/FS_Notification.aspx?Id=12896> and
  <https://rbi.org.in/scriptS/BS_ViewMasDirections.aspx?id=12896>.
- **[S2]** NPCI, *UPI Autopay for Recurring Payments — product overview*:
  <https://npci.org.in/what-we-do/AutoPay/product-overview>.
- **[S3]** NPCI, *UPI Consolidated Circular Version 1.0*, 18 Sep 2026:
  <https://www.npci.org.in/uploads/UPI_Consolidated_Circular_f9c023a0ef.pdf>.
- **[S4]** NPCI, *FAQs — MDR on Select UPI (P2M) Transactions*, updated
  15 Oct 2026:
  <https://npci.org.in/uploads/FA_Qs_Merchant_Discount_Rate_MDR_on_Select_UPI_P2_M_Transactions_Updated_15_October_2026_a1f433513f.pdf>.
- **[S5]** NPCI, *UPI MDR on Select Merchant Transactions Shall be Implemented
  Post Diwali*, 13 Oct 2026:
  <https://www.npci.org.in/uploads/UPI_MDR_on_Select_Merchant_Transactions_Shall_be_Implemented_Post_Diwali_4c9cdd77d5.pdf>.
- **[S6]** RBI, *Inter-operable Regulatory Sandbox (IoRS) FAQs*, updated
  17 Nov 2026: <https://rbi.org.in/scripts/FAQDisplay.aspx?Id=174>.
- **[S7]** MeitY, *Digital Personal Data Protection Rules, 2025*, gazette
  notification 13 Nov 2025:
  <https://meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf>.

> Verification note: exact MCC lists, current retry/peak-hour clauses, the UPI
> MDR effective date and any RBI master-direction amendment must be re-read from
> the live official sources immediately before contracting, coding or filing.
