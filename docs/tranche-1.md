# Tranche 1 — Stellar settlement on testnet

Deliverables D1.1–D1.3. Due award date + 45 days. Implementation lives in this
service (`beekle-stellar-payments`), not the Business Dashboard.

## D1.1 DFNS treasury and settlement accounts

Admin API (requires `X-Admin-Token`):

- `POST /v1/admin/settlement/accounts` — create `treasury_hot`, `treasury_cold`, or `business`
- `GET /v1/admin/settlement/accounts` — list accounts with explorer URLs

Each account stores the public key and DFNS wallet id only. No Stellar secret
seed is persisted. On testnet, Friendbot funds the account and DFNS signs a
Circle USDC `changeTrust`. Hot wallet is for daily payouts; cold is reserve-only
(submit rejects `treasury_cold`).

Config (sandbox only):

```
DFNS_API_URL=https://api.dfns-sandbox.io
DFNS_ORG_ID=or-...
DFNS_SERVICE_ACCOUNT_TOKEN=...
DFNS_CRED_ID=...
DFNS_PRIVATE_KEY=...
```

Local/unit tests can set `SETTLEMENT_DFNS_MODE=fake` when DFNS env is unset.

Completion evidence: staging deploy; public keys and trustlines on a testnet explorer.

## D1.2 USDC send/receive and Horizon listener

- `POST /v1/admin/settlement/payments` with `Idempotency-Key` — DFNS signs and broadcasts USDC payment; retries reuse the derived outbound key
- `GET /v1/admin/settlement/payments/:id`
- Observer watches settlement account public keys (cursor registered at create)
- Inbound payments match `payment_intents` by destination + MEMO_TEXT (memo → Beekle invoice)

Automated suite:

```bash
npm test                 # unit tests including FakeDfns + reconciliation
npm run test:settlement  # opt-in suite that records sample hashes when DFNS + funded hot wallet are configured
```

## D1.3 Ledger reconciliation

- Inbound recognition still posts available vs pending (and review_held)
- Outbound posts DR `merchant_available` / CR `stellar_observed`
- `POST /v1/admin/settlement/reconciliation/run` — Horizon USDC vs available+pending+held for every active settlement account
- Optional interval: `SETTLEMENT_RECON_INTERVAL_MS=86400000`

Completion: report with `unexplainedDifferences: 0` on testnet data.

## Tranche 0

Operational checklist: `docs/tranche-0-checklist.md`.
