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
| `DFNS_*` | API config | Validated at boot. No DFNS call is made in this change |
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
- `DFNS_API_URL` must be `https://api.dfns-sandbox.io`; `DFNS_PRIVATE_KEY` must
  be PEM.
- MoneyGram, DFNS, testnet seeds and `STELLAR_TOML_SIGNING_SECRET` are refused
  unless `STELLAR_NETWORK=testnet`.
- Seeds are checksum-validated. `STELLAR_TOML_SIGNING_SECRET` must match
  `STELLAR_TOML_SIGNING_KEY`.

## 1. Server and domain

1. A Linux host with Docker and Caddy, and a DNS name pointing at it, for
   example `stellar-sandbox.beekle.io`. That name is the Stellar home domain
   and the MoneyGram webhook host.
2. Copy `deploy/Caddyfile.example` to `/etc/caddy/Caddyfile`, set the host
   name, and reload Caddy.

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

## 5. Corridors

USD and USDC only. Nigerian and other African corridors stay on the existing
Beekle rails and are not routed through Stellar.
