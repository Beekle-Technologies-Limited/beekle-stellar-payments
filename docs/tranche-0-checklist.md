# Tranche 0 checklist

Tranche 0 has no product deliverable. It funds onboarding, KYB and infrastructure
before D1.1–D1.3. Owner: Louis Bassey. Amount: $10,000 on acceptance.

## Status board

| Item | Owner | Status | Notes |
| --- | --- | --- | --- |
| SCF acceptance / award onboarding | Louis | Pending | Confirm award date; Tranche 1 due award + 45 days |
| Bridge KYB / sandbox API keys | Louis | Done (per submission) | Sandbox keys held; production is D3.1 |
| MoneyGram partner portal + KYB | Louis | In progress | Testnet allowlisting follows KYB (D2.2) |
| Staging host for Stellar service | Buchi / Louis | Done | https://stellar-sandbox.beekle.io on Contabo `207.180.197.152` (`/opt/beekle-stellar-payments`, nginx TLS, API `127.0.0.1:4320`) |
| DFNS sandbox organisation | Buchi | Pending | Service account, credential id, PEM private key; hot/cold wallet policy; no raw treasury seeds on app hosts |
| MySQL for Stellar service (separate from Core Postgres) | Buchi | Done | Docker MySQL volume `beekle_sandbox_mysql`; migrations on boot |
| Ops secrets vault | Buchi | Partial | `/etc/beekle-stellar/sandbox.env` (mode 600) has DB/webhook/admin; DFNS still empty |

## DFNS sandbox policy (required before D1.1)

1. Create a DFNS sandbox org and service account.
2. Register an asymmetric credential; store only the public half in DFNS.
3. Keep `DFNS_PRIVATE_KEY` (PEM) and `DFNS_SERVICE_ACCOUNT_TOKEN` in the host secrets file (`/etc/beekle-stellar/sandbox.env`), mode 600.
4. Set `DFNS_API_URL=https://api.dfns-sandbox.io`. This build refuses production DFNS URLs.
5. Configure signer weights in DFNS: hot wallet for daily payouts, cold wallet for the reserve. Application hosts never embed Stellar secret seeds for treasury keys.

## Staging deploy (required before D1.1 completion evidence)

Follow `docs/sandbox-setup.md`:

```bash
sudo install -d -m 700 /etc/beekle-stellar
sudo install -m 600 deploy/sandbox.env.example /etc/beekle-stellar/sandbox.env
# fill secrets, including DFNS_* and ADMIN_TOKEN
docker compose -f docker-compose.sandbox.yml up -d --build
curl -s https://stellar-sandbox.example.com/health
```

Health must report `database: up` and `stellar.network: testnet`. After D1.1, settlement accounts and trustlines are verifiable on a testnet explorer by public key.

## Explicitly not Tranche 0

- No DFNS wallet creation in this tranche (that is D1.1).
- No USDC send/receive automation (D1.2).
- No daily on-chain reconciliation report (D1.3).
- No Business Dashboard USDC UI (D2.4).
