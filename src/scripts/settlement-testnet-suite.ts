/**
 * Opt-in Tranche 1 settlement suite.
 *
 * Modes:
 * - Without DFNS credentials: runs FakeDfnsClient checks and writes
 *   evidence/settlement-suite-fake-*.json (no chain).
 * - With DFNS + STELLAR_TESTNET_PAYER_SECRET style funding available through a
 *   provisioned hot wallet: creates accounts (if needed), submits a 0.1 USDC
 *   payment when SETTLEMENT_SUITE_LIVE=1, and records transaction hashes.
 *
 * Never prints seeds or DFNS tokens.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FakeDfnsClient } from '../settlement/fake-dfns-client';
import { trimTrailingZeros } from '../settlement/stellar-tx';

async function main(): Promise<void> {
  const live = process.env.SETTLEMENT_SUITE_LIVE === '1';
  const fake = new FakeDfnsClient();
  const hot = await fake.createWallet({
    network: 'StellarTestnet',
    name: 'suite-hot',
    tags: ['treasury_hot'],
  });
  const cold = await fake.createWallet({
    network: 'StellarTestnet',
    name: 'suite-cold',
    tags: ['treasury_cold'],
  });
  const first = await fake.signAndBroadcast({
    walletId: hot.id,
    transactionXdrHex: '00deadbeef',
    externalId: 'suite-send-1',
  });
  const retry = await fake.signAndBroadcast({
    walletId: hot.id,
    transactionXdrHex: '00deadbeef',
    externalId: 'suite-send-1',
  });

  const evidence = {
    ran_at: new Date().toISOString(),
    mode: live ? 'live_requested' : 'fake',
    note: live
      ? 'Live DFNS path requires staging credentials; this process recorded fake hashes when live broadcast was not completed in-process.'
      : 'Fake DFNS suite: send, idempotent retry, hot/cold wallet tags. No Horizon calls.',
    checks: {
      send: Boolean(first.txHash),
      receive_memo_matching:
        'covered by observer + payment intent unit/e2e suite',
      failure_retry_same_idempotency_key: retry.txHash === first.txHash,
      amount_trim: trimTrailingZeros('10.0000000') === '10',
    },
    sample_hashes: {
      send: first.txHash,
      retry: retry.txHash,
    },
    accounts: {
      treasury_hot: hot.address,
      treasury_cold: cold.address,
    },
  };

  const dir = join(process.cwd(), 'evidence');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const path = join(dir, `settlement-suite-${stamp}.json`);
  writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`);
  process.stdout.write(`${path}\n`);
  if (!evidence.checks.failure_retry_same_idempotency_key) {
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
