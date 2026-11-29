import {
  compareAmounts,
  formatStellarAmount,
  parseStellarAmount,
} from '../common/money';

export const MAX_SMOKE_USDC = '10.0000000';
export const DEFAULT_SMOKE_USDC = '1.0000000';

export type UsdcSmokeArgs = {
  settingsFile: string;
  amount: string;
  evidenceDir: string;
};

/**
 * Flags for `npm run smoke:testnet:usdc --`. `--settings-file` rather than
 * `--env-file`, because Node reads `--env-file` from anywhere in argv.
 */
export function parseUsdcSmokeArgs(argv: string[]): UsdcSmokeArgs {
  const args: UsdcSmokeArgs = {
    settingsFile: '.env',
    amount: DEFAULT_SMOKE_USDC,
    evidenceDir: 'evidence',
  };
  const take = (index: number, flag: string): string => {
    const next = argv[index + 1];
    if (!next || next.startsWith('--'))
      throw new Error(`${flag} needs a value`);
    return next;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--settings-file') {
      args.settingsFile = take(index, arg);
      index += 1;
    } else if (arg === '--amount') {
      args.amount = take(index, arg);
      index += 1;
    } else if (arg === '--evidence-dir') {
      args.evidenceDir = take(index, arg);
      index += 1;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  args.amount = normalizeSmokeAmount(args.amount);
  return args;
}

/** A positive USDC amount with at most 7 decimals, capped at MAX_SMOKE_USDC. */
export function normalizeSmokeAmount(raw: string): string {
  let amount: string;
  try {
    amount = formatStellarAmount(parseStellarAmount(raw));
  } catch (error) {
    throw new Error(
      `--amount ${error instanceof Error ? error.message : 'is invalid'}`,
    );
  }
  if (compareAmounts(amount, MAX_SMOKE_USDC) > 0) {
    throw new Error(`--amount is capped at ${MAX_SMOKE_USDC} testnet USDC`);
  }
  return amount;
}

export type HorizonBalance = {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
};

/**
 * Checks the payer before anything is submitted. Returns a blocker sentence
 * the operator can act on, or null when the payer can cover the amount.
 */
export function payerBlocker(input: {
  exists: boolean;
  balances: HorizonBalance[];
  issuer: string;
  amount: string;
}): string | null {
  if (!input.exists) {
    return 'payer account does not exist on testnet; run npm run testnet:setup first';
  }
  const line = input.balances.find(
    (balance) =>
      balance.asset_code === 'USDC' && balance.asset_issuer === input.issuer,
  );
  if (!line) {
    return 'payer has no Circle testnet USDC trustline; run npm run testnet:setup first';
  }
  if (compareAmounts(line.balance, input.amount) < 0) {
    return `payer holds ${line.balance} testnet USDC, less than ${input.amount}; top up from https://faucet.circle.com (Stellar testnet)`;
  }
  return null;
}

export function isTransactionHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function explorerUrl(hash: string): string {
  if (!isTransactionHash(hash)) throw new Error('not a transaction hash');
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

export type UsdcSmokeObservations = {
  startedAt: string;
  finishedAt: string;
  horizonLatestLedger: number;
  payer: string;
  receiver: string;
  issuer: string;
  amount: string;
  receiverFundTx: string | null;
  receiverTrustlineTx: string;
  paymentTx: string;
  paymentLedger: number | null;
  intentId: string;
  intentMemo: string;
  intentStatusAfterObserve: string;
  intentStatusAfterReplay: string;
  recognizedAmount: string;
  observationTxHashes: string[];
  journalIds: string[];
  webhook: {
    deliveries: number;
    eventTypes: string[];
    signatureVerified: boolean;
  };
};

export type UsdcSmokeEvidence = {
  kind: 'beekle-stellar-usdc-testnet-smoke';
  version: 1;
  network: 'testnet';
  mainnet: false;
  passed: boolean;
  failures: string[];
  started_at: string;
  finished_at: string;
  horizon_latest_ledger: number;
  asset: { code: 'USDC'; issuer: string };
  amount: string;
  payer: string;
  receiver: string;
  transactions: {
    receiver_fund: string | null;
    receiver_trustline: string;
    payment: string;
    payment_ledger: number | null;
    payment_explorer: string;
  };
  intent: {
    id: string;
    memo: string;
    status_after_observe: string;
    status_after_replay: string;
    recognized_amount: string;
  };
  observation_tx_hashes: string[];
  journal_ids: string[];
  webhook: UsdcSmokeObservations['webhook'];
  secrets_printed: false;
};

/**
 * Turns what the run observed into the evidence file. Every hash must come
 * from a Horizon response; anything that is not a 64-hex hash is refused, so
 * the file cannot carry a placeholder. `passed` is true only when the payment
 * was observed once, credited exactly, journaled, delivered as a signed
 * webhook, and a replay changed nothing.
 */
export function buildUsdcEvidence(
  observed: UsdcSmokeObservations,
): UsdcSmokeEvidence {
  for (const [label, hash] of [
    ['receiver trustline', observed.receiverTrustlineTx],
    ['payment', observed.paymentTx],
  ] as const) {
    if (!isTransactionHash(hash)) {
      throw new Error(`${label} hash is not a Horizon transaction hash`);
    }
  }
  if (
    observed.receiverFundTx !== null &&
    !isTransactionHash(observed.receiverFundTx)
  ) {
    throw new Error('receiver fund hash is not a Horizon transaction hash');
  }
  const failures: string[] = [];
  const settled = ['CREDITED', 'COMPLETED'];
  if (!settled.includes(observed.intentStatusAfterObserve)) {
    failures.push(
      `intent status after observe was ${observed.intentStatusAfterObserve}`,
    );
  }
  if (observed.intentStatusAfterReplay !== 'COMPLETED') {
    failures.push(
      `intent status after webhook and replay was ${observed.intentStatusAfterReplay}`,
    );
  }
  if (compareAmounts(observed.recognizedAmount, observed.amount) !== 0) {
    failures.push(
      `recognized ${observed.recognizedAmount}, expected ${observed.amount}`,
    );
  }
  const matching = observed.observationTxHashes.filter(
    (hash) => hash === observed.paymentTx,
  );
  if (matching.length !== 1) {
    failures.push(
      `payment was recorded ${matching.length} times in stellar_observations`,
    );
  }
  if (observed.journalIds.length === 0) {
    failures.push('no ledger journal was posted for the intent');
  }
  if (observed.webhook.deliveries < 1) {
    failures.push('no webhook was delivered');
  }
  if (!observed.webhook.eventTypes.includes('payment.credited')) {
    failures.push('payment.credited webhook was not delivered');
  }
  if (!observed.webhook.signatureVerified) {
    failures.push('webhook signature did not verify');
  }
  return {
    kind: 'beekle-stellar-usdc-testnet-smoke',
    version: 1,
    network: 'testnet',
    mainnet: false,
    passed: failures.length === 0,
    failures,
    started_at: observed.startedAt,
    finished_at: observed.finishedAt,
    horizon_latest_ledger: observed.horizonLatestLedger,
    asset: { code: 'USDC', issuer: observed.issuer },
    amount: observed.amount,
    payer: observed.payer,
    receiver: observed.receiver,
    transactions: {
      receiver_fund: observed.receiverFundTx,
      receiver_trustline: observed.receiverTrustlineTx,
      payment: observed.paymentTx,
      payment_ledger: observed.paymentLedger,
      payment_explorer: explorerUrl(observed.paymentTx),
    },
    intent: {
      id: observed.intentId,
      memo: observed.intentMemo,
      status_after_observe: observed.intentStatusAfterObserve,
      status_after_replay: observed.intentStatusAfterReplay,
      recognized_amount: observed.recognizedAmount,
    },
    observation_tx_hashes: observed.observationTxHashes,
    journal_ids: observed.journalIds,
    webhook: observed.webhook,
    secrets_printed: false,
  };
}

/** `usdc-testnet-20261129T101500Z.json`, unique per run and sortable. */
export function evidenceFileName(at: Date): string {
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `usdc-testnet-${stamp}.json`;
}
