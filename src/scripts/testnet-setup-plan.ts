export type SetupArgs = {
  envFile: string;
  dryRun: boolean;
};

/**
 * The flag is --settings-file, not --env-file: Node 24 reads --env-file from
 * anywhere in argv and would load the file itself.
 */
export function parseSetupArgs(argv: string[]): SetupArgs {
  const args: SetupArgs = { envFile: '.env', dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') {
      args.dryRun = true;
    } else if (arg === '--settings-file') {
      const next = argv[index + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--settings-file needs a path');
      }
      args.envFile = next;
      index += 1;
    } else if (arg.startsWith('--settings-file=')) {
      const path = arg.slice('--settings-file='.length);
      if (!path) throw new Error('--settings-file needs a path');
      args.envFile = path;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return args;
}

export type AccountRole = 'payer' | 'cashout' | 'cashin';

export type AccountState = {
  role: AccountRole;
  publicKey: string;
  /** True when this run holds the seed and can sign for the account. */
  canSign: boolean;
  exists: boolean;
  hasUsdcTrustline: boolean;
  usdcBalance: string | null;
};

export type SetupStep =
  | { role: AccountRole; publicKey: string; action: 'friendbot' }
  | { role: AccountRole; publicKey: string; action: 'change_trust_usdc' }
  | {
      role: AccountRole;
      publicKey: string;
      action: 'report';
      note: string;
    };

/**
 * Decides what the setup script will do for each account. It funds and adds
 * the USDC trustline only for accounts whose seed is configured. Accounts
 * known only by public key (wallets registered in the MoneyGram portal) are
 * reported, never touched.
 */
export function planTestnetSetup(accounts: AccountState[]): SetupStep[] {
  const steps: SetupStep[] = [];
  for (const account of accounts) {
    const base = { role: account.role, publicKey: account.publicKey };
    if (!account.canSign) {
      if (!account.exists) {
        steps.push({
          ...base,
          action: 'report',
          note: 'account does not exist on testnet; fund it from the wallet that holds its key',
        });
      } else if (!account.hasUsdcTrustline) {
        steps.push({
          ...base,
          action: 'report',
          note: 'account has no USDC trustline; add it from the wallet that holds its key',
        });
      } else {
        steps.push({ ...base, action: 'report', note: 'ready' });
      }
      continue;
    }
    if (!account.exists) steps.push({ ...base, action: 'friendbot' });
    if (!account.hasUsdcTrustline) {
      steps.push({ ...base, action: 'change_trust_usdc' });
    }
    if (account.exists && account.hasUsdcTrustline) {
      steps.push({ ...base, action: 'report', note: 'ready' });
    }
  }
  return steps;
}

/** Rejects two roles pointing at the same account, which would hide mistakes. */
export function assertDistinctAccounts(
  accounts: { role: AccountRole; publicKey: string }[],
): void {
  const seen = new Map<string, AccountRole>();
  for (const account of accounts) {
    const earlier = seen.get(account.publicKey);
    if (earlier && earlier !== account.role) {
      throw new Error(
        `${earlier} and ${account.role} use the same account ${account.publicKey}`,
      );
    }
    seen.set(account.publicKey, account.role);
  }
}
