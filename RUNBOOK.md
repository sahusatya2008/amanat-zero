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

Covers (8 tests): canonical JSON + Ed25519 domain separation, the full mandate →
child mandate → attestation → escrow → receipt → revocation journey, condition
failure, caps/idempotency/zero-fee policy, the HTTP surface, selective
disclosure, extra condition types, and browser-generated signatures.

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

## What works today

- Signed mandates (Ed25519 over canonical JSON), revocation, suspension
- Child mandates with parent/child cap and condition intersection
- Signed attestations and condition evaluation
- Simulated escrow locks, release, cancel, idempotency and replay protection
- Signed, independently verifiable receipts with Merkle-commitment selective disclosure
- Seven condition types: invoice hash, delivery, attestation, minimum amount, payee allowlist, time window, geofence
- Hash-chained consent and audit ledgers with verification
- Four rail adapters: UPI (0% Amanat platform fee), cards, netbanking, wallets (partner fees shown separately)
- Browser workbench: WebCrypto key generation and client-side signing
- Operator console, CSV exports, dual-control override recording

## What does not exist

- Real money, real UPI, real bank settlement
- Real KYC, real card storage, PPI, lending, crypto, cross-border transfer
- A Git repository, a container, a public address or any deployment
- Any change to NADI Pay / SNSX Bank, its port `8000`, DB, repo or hosting

All simulated rail references are prefixed `SANDBOX-` and must never be treated
as settlement proof. The database lives at `data/amanat.db` (gitignored).
