# Evidence

`npm run smoke:testnet:usdc` writes one JSON file per run here, named
`usdc-testnet-<UTC timestamp>.json`. The `sandbox-smoke` workflow uploads the
same file as the `usdc-testnet-evidence` artifact.

`npm run test:settlement` writes `settlement-suite-<UTC timestamp>.json` with
Fake DFNS send/retry hashes (or live hashes when `SETTLEMENT_SUITE_LIVE=1` and
DFNS sandbox credentials are configured). CI uploads those artifacts too.

Each file records the payer and receiver public keys, the receiver funding and
trustline transactions, the USDC payment hash with its stellar.expert link,
the intent id and memo, the observed hashes, the ledger journal ids, the
webhook result, and `passed` with any failed checks. Hashes are taken from
Horizon responses; the builder refuses anything that is not a 64-hex hash.

All of it is Stellar testnet. No file here is evidence of a mainnet payment.
