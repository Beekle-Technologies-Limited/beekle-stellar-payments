# Testnet sandbox setup

This is the checklist for running the service against Stellar testnet with
MoneyGram Ramps sandbox (playground) and DFNS sandbox credentials. Nothing in
this setup touches mainnet, and the build refuses production MoneyGram or DFNS
settings.

## What the service does with the settings

| Setting block | Used by | Effect today |
| --- | --- | --- |
| `STELLAR_TOML_*` | API | Serves `/.well-known/stellar.toml` (404 while unset) |
| `MONEYGRAM_*` | API config | Validated at boot. No MoneyGram call is made in this change |
| `DFNS_*` | Settlement + config | Validated at boot. When set, used by `/v1/admin/settlement/*` to create wallets and sign USDC transactions |
| `STELLAR_TESTNET_*_SECRET` | `testnet:setup` and smoke scripts | Signs testnet setup and smoke transactions. The API never signs with them |

Each block is off while all of its variables are unset. Once any variable of
a block is set, the whole block must be valid or the process will not start.
Secrets are held in a wrapper that prints `[redacted]` in logs, JSON and
errors.

Guards enforced at boot:

- `MONEYGRAM_ENV` must be `sandbox`; `MONEYGRAM_API_BASE` must be
  `https://playground.xramps.moneygram.com/api`; keys must start with
  `ramps_pk_sbox_` and `ramps_sk_sbox_`.
- `MONEYGRAM_WEBHOOK_VERIFY_KEY` must equal the key MoneyGram publishes for
  sandbox webhooks (`GCSESAP5ILVM6CWIEGK2SDOCQU7PHVFYYT7JNKRDAQNVQWKD5YEE5ZJ4`).
- `MONEYGRAM_WEBHOOK_HOST` must be a bare host name (no scheme, port, path or
  IP address), because MoneyGram signs `{timestamp}.{host}.{body}`.
- `DFNS_API_URL` must be `https://api.dfns-sandbox.io`; `DFNS_ORG_ID` is
  required; `DFNS_PRIVATE_KEY` must be PEM.
- MoneyGram, DFNS, testnet seeds and `STELLAR_TOML_SIGNING_SECRET` are refused
  unless `STELLAR_NETWORK=testnet`.
- Seeds are checksum-validated. `STELLAR_TOML_SIGNING_SECRET` must match
  `STELLAR_TOML_SIGNING_KEY`.

## 1. Server and domain

**Live Contabo staging (preferred):** `stellar-sandbox.beekle.io` on
`207.180.197.152` (same VMI as business/gateway/checkout). The API binds
`127.0.0.1:4320` because `4317` is used by OpenTelemetry. Nginx + Let's Encrypt
terminate TLS. Bootstrap: `deploy/contabo-bootstrap.sh` after rsync to
`/opt/beekle-stellar-payments`. Nginx template:
`deploy/nginx-stellar-sandbox.beekle.io.conf`.

Alternative (generic Linux + Caddy):

1. A Linux host with Docker and Caddy, and a DNS name pointing at it, for
   example `stellar-sandbox.beekle.io`. That name is the Stellar home domain
   and the MoneyGram webhook host.
2. Copy `deploy/Caddyfile.example` to `/etc/caddy/Caddyfile`, set the host
   name, and reload Caddy. Use compose port `4320` if `4317` is already taken.

## 2. Settings file

```bash
sudo install -d -m 700 /etc/beekle-stellar
sudo install -m 600 deploy/sandbox.env.example /etc/beekle-stellar/sandbox.env
sudo editor /etc/beekle-stellar/sandbox.env
```

Fill in the database passwords, `WEBHOOK_ENCRYPTION_KEY`
(`openssl rand -base64 32`), `ADMIN_TOKEN`, and the blocks you need. Keep the
file out of the repository and out of chat.

## 3. Testnet accounts

Generate keys in a wallet you control (for example Stellar Laboratory on
testnet) and put the seeds in the settings file:

- `STELLAR_TESTNET_PAYER_SECRET`: pays USDC in the smoke run.
- `STELLAR_TESTNET_CASHOUT_SECRET`: the custodian cash-out wallet; its public
  key is the one registered in the MoneyGram portal as
  `MONEYGRAM_CASHOUT_WALLET`.

Then:

```bash
npm ci
npm run testnet:setup -- --settings-file /etc/beekle-stellar/sandbox.env --dry-run
npm run testnet:setup -- --settings-file /etc/beekle-stellar/sandbox.env
```

The script funds missing accounts with Friendbot (XLM only), adds the Circle
testnet USDC trustline, and reports the state of portal wallets it only knows
by public key. It prints public keys and transaction hashes, never seeds.

Friendbot does not dispense USDC. Get testnet USDC for the payer from
[Circle's faucet](https://faucet.circle.com) (choose Stellar testnet); the
faucet needs a person to solve a captcha.

## 4. Start the stack

```bash
docker compose -f docker-compose.sandbox.yml up -d --build
curl -s https://stellar-sandbox.example.com/health
curl -si https://stellar-sandbox.example.com/.well-known/stellar.toml
```

The toml response must be `text/plain` with
`Access-Control-Allow-Origin: *`. The file lists the network, Horizon URL,
signing key, accounts and accepted assets. It does not advertise SEP-6, SEP-10,
SEP-24 or SEP-31 endpoints, because this service does not run them.

## 5. USDC testnet smoke

`npm run smoke:testnet:usdc` proves the checkout path with Circle testnet
USDC instead of XLM:

1. Creates a fresh receiver account and its USDC trustline. The receiver seed
   stays in memory and is discarded.
2. Creates a payment intent for that receiver.
3. The payer sends the amount (default 1 USDC, at most 10) with the intent
   memo.
4. Polls the observer until the intent is credited, delivers the signed
   webhook to a local listener, verifies the signature, and replays the
   observer to confirm nothing changes.
5. Writes `evidence/usdc-testnet-<UTC timestamp>.json`.

It stops before submitting anything, with exit code 2 and a `BLOCKER` line,
when the payer secret is missing, the payer account does not exist, it has no
Circle USDC trustline, or its balance is below the amount. The database name
must end in `_smoke` or `_test` (`SMOKE_DB_NAME`, default
`beekle_stellar_smoke`) because the run truncates its tables.

Locally:

```bash
npm run smoke:testnet:usdc -- --settings-file /etc/beekle-stellar/sandbox.env --amount 1
```

From GitHub: the `sandbox-smoke` workflow (Actions, Run workflow). It needs:

1. A GitHub environment named `sandbox` (Settings, Environments), ideally with
   a required reviewer.
2. The environment secret `STELLAR_TESTNET_PAYER_SECRET`:
   `gh secret set STELLAR_TESTNET_PAYER_SECRET --env sandbox`.
3. The payer account funded on testnet, with the USDC trustline
   (`npm run testnet:setup`) and USDC from Circle's faucet.

The evidence file is uploaded as the `usdc-testnet-evidence` artifact.

## 6. Corridors

USD and USDC only. Nigerian and other African corridors stay on the existing
Beekle rails and are not routed through Stellar.
