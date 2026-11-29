import {
  assertDistinctAccounts,
  parseSetupArgs,
  planTestnetSetup,
  type AccountState,
} from './testnet-setup-plan';

const G1 = `G${'A'.repeat(55)}`;
const G2 = `G${'B'.repeat(55)}`;

function state(overrides: Partial<AccountState>): AccountState {
  return {
    role: 'payer',
    publicKey: G1,
    canSign: true,
    exists: true,
    hasUsdcTrustline: true,
    usdcBalance: '0.0000000',
    ...overrides,
  };
}

describe('parseSetupArgs', () => {
  it('defaults to .env without dry run', () => {
    expect(parseSetupArgs([])).toEqual({ envFile: '.env', dryRun: false });
  });

  it('reads both env-file forms and dry run', () => {
    expect(
      parseSetupArgs(['--settings-file', '/etc/x.env', '--dry-run']),
    ).toEqual({
      envFile: '/etc/x.env',
      dryRun: true,
    });
    expect(parseSetupArgs(['--settings-file=/tmp/y.env']).envFile).toBe(
      '/tmp/y.env',
    );
  });

  it('refuses unknown or incomplete arguments', () => {
    expect(() => parseSetupArgs(['--settings-file'])).toThrow(/needs a path/);
    expect(() => parseSetupArgs(['--settings-file', '--dry-run'])).toThrow(
      /needs a path/,
    );
    expect(() => parseSetupArgs(['--mainnet'])).toThrow(/unknown argument/);
  });
});

describe('planTestnetSetup', () => {
  it('funds and trusts a missing signer account', () => {
    expect(
      planTestnetSetup([state({ exists: false, hasUsdcTrustline: false })]),
    ).toEqual([
      { role: 'payer', publicKey: G1, action: 'friendbot' },
      { role: 'payer', publicKey: G1, action: 'change_trust_usdc' },
    ]);
  });

  it('only adds the trustline when the account exists', () => {
    expect(planTestnetSetup([state({ hasUsdcTrustline: false })])).toEqual([
      { role: 'payer', publicKey: G1, action: 'change_trust_usdc' },
    ]);
  });

  it('reports a ready account without changes', () => {
    expect(planTestnetSetup([state({})])).toEqual([
      { role: 'payer', publicKey: G1, action: 'report', note: 'ready' },
    ]);
  });

  it('never touches an account it cannot sign for', () => {
    const steps = planTestnetSetup([
      state({ role: 'cashin', publicKey: G2, canSign: false, exists: false }),
      state({
        role: 'cashout',
        publicKey: G1,
        canSign: false,
        hasUsdcTrustline: false,
      }),
    ]);
    expect(steps.every((step) => step.action === 'report')).toBe(true);
    expect(steps).toHaveLength(2);
  });
});

describe('assertDistinctAccounts', () => {
  it('refuses two roles on one account', () => {
    expect(() =>
      assertDistinctAccounts([
        { role: 'payer', publicKey: G1 },
        { role: 'cashout', publicKey: G1 },
      ]),
    ).toThrow(/same account/);
  });

  it('accepts distinct accounts', () => {
    expect(() =>
      assertDistinctAccounts([
        { role: 'payer', publicKey: G1 },
        { role: 'cashin', publicKey: G2 },
      ]),
    ).not.toThrow();
  });
});
