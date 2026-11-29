import { CIRCLE_USDC } from '../stellar/known-assets';
import {
  DEFAULT_SMOKE_USDC,
  buildUsdcEvidence,
  evidenceFileName,
  explorerUrl,
  isTransactionHash,
  normalizeSmokeAmount,
  parseUsdcSmokeArgs,
  payerBlocker,
  type UsdcSmokeObservations,
} from './usdc-smoke-evidence';

const ISSUER = CIRCLE_USDC.testnet.issuer;
// Shape-only fixtures for the pure evidence builder. They are not testnet
// transactions and never leave this test.
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);

function observed(
  overrides: Partial<UsdcSmokeObservations> = {},
): UsdcSmokeObservations {
  return {
    startedAt: '2026-11-29T09:00:00.000Z',
    finishedAt: '2026-11-29T09:01:00.000Z',
    horizonLatestLedger: 100,
    payer: `G${'P'.repeat(55)}`,
    receiver: `G${'R'.repeat(55)}`,
    issuer: ISSUER,
    amount: '1.0000000',
    receiverFundTx: HASH_A,
    receiverTrustlineTx: HASH_B,
    paymentTx: HASH_C,
    paymentLedger: 101,
    intentId: '00000000-0000-4000-8000-000000000001',
    intentMemo: 'bk-123',
    intentStatusAfterObserve: 'CREDITED',
    intentStatusAfterReplay: 'COMPLETED',
    recognizedAmount: '1.0000000',
    observationTxHashes: [HASH_C],
    journalIds: ['00000000-0000-4000-8000-0000000000aa'],
    webhook: {
      deliveries: 1,
      eventTypes: ['payment.credited'],
      signatureVerified: true,
    },
    ...overrides,
  };
}

describe('parseUsdcSmokeArgs', () => {
  it('uses safe defaults', () => {
    expect(parseUsdcSmokeArgs([])).toEqual({
      settingsFile: '.env',
      amount: DEFAULT_SMOKE_USDC,
      evidenceDir: 'evidence',
    });
  });

  it('reads all flags and normalises the amount', () => {
    expect(
      parseUsdcSmokeArgs([
        '--settings-file',
        '/etc/s.env',
        '--amount',
        '2.5',
        '--evidence-dir',
        'out-evidence',
      ]),
    ).toEqual({
      settingsFile: '/etc/s.env',
      amount: '2.5000000',
      evidenceDir: 'out-evidence',
    });
  });

  it('refuses unknown flags and missing values', () => {
    expect(() => parseUsdcSmokeArgs(['--env-file', 'x'])).toThrow(/unknown/);
    expect(() => parseUsdcSmokeArgs(['--amount'])).toThrow(/needs a value/);
  });
});

describe('normalizeSmokeAmount', () => {
  it.each(['0', '-1', '1e2', '1.12345678', '10.0000001', 'abc'])(
    'refuses %s',
    (raw) => {
      expect(() => normalizeSmokeAmount(raw)).toThrow(/--amount/);
    },
  );

  it('accepts the cap', () => {
    expect(normalizeSmokeAmount('10')).toBe('10.0000000');
  });
});

describe('payerBlocker', () => {
  const usdcLine = (balance: string) => ({
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: ISSUER,
    balance,
  });

  it('blocks a missing account', () => {
    expect(
      payerBlocker({
        exists: false,
        balances: [],
        issuer: ISSUER,
        amount: '1',
      }),
    ).toMatch(/does not exist/);
  });

  it('blocks a payer without the Circle trustline', () => {
    expect(
      payerBlocker({
        exists: true,
        balances: [
          { asset_type: 'native', balance: '10000.0000000' },
          { ...usdcLine('50'), asset_issuer: `G${'X'.repeat(55)}` },
        ],
        issuer: ISSUER,
        amount: '1.0000000',
      }),
    ).toMatch(/no Circle testnet USDC trustline/);
  });

  it('blocks an insufficient balance and points at the faucet', () => {
    expect(
      payerBlocker({
        exists: true,
        balances: [usdcLine('0.5000000')],
        issuer: ISSUER,
        amount: '1.0000000',
      }),
    ).toMatch(/faucet\.circle\.com/);
  });

  it('allows a funded payer', () => {
    expect(
      payerBlocker({
        exists: true,
        balances: [usdcLine('1.0000000')],
        issuer: ISSUER,
        amount: '1.0000000',
      }),
    ).toBeNull();
  });
});

describe('buildUsdcEvidence', () => {
  it('passes a complete run and links the payment', () => {
    const evidence = buildUsdcEvidence(observed());
    expect(evidence.passed).toBe(true);
    expect(evidence.failures).toEqual([]);
    expect(evidence.mainnet).toBe(false);
    expect(evidence.transactions.payment_explorer).toBe(
      `https://stellar.expert/explorer/testnet/tx/${HASH_C}`,
    );
    expect(evidence.asset).toEqual({ code: 'USDC', issuer: ISSUER });
  });

  it('refuses a placeholder or missing payment hash', () => {
    expect(() => buildUsdcEvidence(observed({ paymentTx: 'pending' }))).toThrow(
      /payment hash/,
    );
    expect(() =>
      buildUsdcEvidence(observed({ receiverTrustlineTx: '' })),
    ).toThrow(/trustline hash/);
    expect(() =>
      buildUsdcEvidence(observed({ receiverFundTx: 'TODO' })),
    ).toThrow(/fund hash/);
  });

  it('records each failed check', () => {
    const evidence = buildUsdcEvidence(
      observed({
        intentStatusAfterObserve: 'PENDING',
        intentStatusAfterReplay: 'CREDITED',
        recognizedAmount: '0.5000000',
        observationTxHashes: [HASH_C, HASH_C],
        journalIds: [],
        webhook: { deliveries: 0, eventTypes: [], signatureVerified: false },
      }),
    );
    expect(evidence.passed).toBe(false);
    expect(evidence.failures).toEqual([
      'intent status after observe was PENDING',
      'intent status after webhook and replay was CREDITED',
      'recognized 0.5000000, expected 1.0000000',
      'payment was recorded 2 times in stellar_observations',
      'no ledger journal was posted for the intent',
      'no webhook was delivered',
      'payment.credited webhook was not delivered',
      'webhook signature did not verify',
    ]);
  });
});

describe('helpers', () => {
  it('recognises transaction hashes', () => {
    expect(isTransactionHash(HASH_A)).toBe(true);
    expect(isTransactionHash(HASH_A.toUpperCase())).toBe(false);
    expect(isTransactionHash('abc')).toBe(false);
    expect(isTransactionHash(null)).toBe(false);
    expect(() => explorerUrl('nope')).toThrow();
  });

  it('names evidence files by UTC timestamp', () => {
    expect(evidenceFileName(new Date('2026-11-29T09:15:00.123Z'))).toBe(
      'usdc-testnet-20261129T091500Z.json',
    );
  });
});
