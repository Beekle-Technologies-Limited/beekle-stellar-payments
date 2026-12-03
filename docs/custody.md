# Custody

## What this service does

Inbound checkout is **merchant self-custody**.

- The merchant registers a Stellar account id (`G...`). Only the public key is stored.
- The customer signs the payment in their own wallet, using the SEP-7 request.
- Beekle watches Horizon. It does not co-sign, sponsor, or submit that payment.
- The MySQL ledger records that an invoice was paid. It is not a balance Beekle can withdraw.
- The destination account must already exist and must trust the asset. A missing trustline fails on the network, and this service simply never sees a successful payment.
- Beekle cannot refund. The merchant already has the funds in their account. If they return funds themselves, an operator can record that fact. The record is marked `on_chain_verified: false` and no transaction is submitted.

The demo can also generate a watch-only public key by encoding random bytes as an account id. No seed is created. That address cannot receive a successful payment until someone funds it, and nobody in this system can spend from it.

## Custodial settlement (Tranche 1)

The award-funded settlement layer creates Beekle-controlled Stellar accounts
signed through DFNS sandbox:

- `settlement_accounts` stores the public key and DFNS wallet id only
- Friendbot (testnet) and USDC `changeTrust` are submitted via DFNS; seeds never
  enter MySQL, `.env`, logs, or API responses
- `treasury_hot` submits daily USDC payouts; `treasury_cold` is reserve-only
- Per-business settlement accounts link to a merchant id
- Daily reconciliation compares Horizon USDC to available + pending + held

Admin routes: `/v1/admin/settlement/*`. See `docs/tranche-1.md`.

The original merchant checkout path above remains watch-only and self-custodial.

Webhook signing secrets are not Stellar keys. They are random server-side tokens used to HMAC outbound events. At rest they are AES-256-GCM ciphertext in `webhook_secret_ciphertext`, with the merchant id as authenticated data. Production boot refuses to start without `WEBHOOK_ENCRYPTION_KEY`. `WEBHOOK_SECRETS_DEV_MODE=local` keeps a process-only key in memory and is refused when `NODE_ENV=production`. The example environment does not contain a production key. This encryption does not cover a Stellar seed, because no seed is stored, and it is not a custodial signer.
