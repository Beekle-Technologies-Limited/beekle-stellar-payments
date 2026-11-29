import { loadEnvFile } from '../config/load-env-file';
import { loadIntegrationsConfig } from '../config/integrations-config';
import { CIRCLE_USDC } from '../stellar/known-assets';
import { STELLAR_NETWORKS } from '../stellar/networks';
import { guardedLogger, safeErrorText } from './seed-guard';
import {
  assertDistinctAccounts,
  parseSetupArgs,
  planTestnetSetup,
  type AccountRole,
  type AccountState,
} from './testnet-setup-plan';

/**
 * Prepares the sandbox accounts on Stellar testnet:
 * - funds the payer and cash-out accounts with Friendbot when they are missing,
 * - adds the Circle testnet USDC trustline to them,
 * - reports the state of the MoneyGram portal wallets known by public key.
 *
 * Usage: npm run testnet:setup -- --settings-file /etc/beekle-stellar/sandbox.env [--dry-run]
 *
 * Prints public keys and transaction hashes only. Refuses any network other
 * than testnet. Friendbot dispenses XLM only; testnet USDC comes from Circle's
 * faucet (https://faucet.circle.com), which needs a person to solve a captcha.
 */
async function main(): Promise<void> {
  const args = parseSetupArgs(process.argv.slice(2));
  loadEnvFile(args.envFile);
  if ((process.env.STELLAR_NETWORK ?? '').trim() !== 'testnet') {
    throw new Error('testnet:setup only runs with STELLAR_NETWORK=testnet');
  }
  const integrations = loadIntegrationsConfig(process.env, 'testnet');
  const sdk = await import('@stellar/stellar-sdk');
  if (sdk.Networks.TESTNET !== STELLAR_NETWORKS.testnet.passphrase) {
    throw new Error('SDK testnet passphrase does not match the pinned value');
  }

  const signers = new Map<string, InstanceType<typeof sdk.Keypair>>();
  const roles: { role: AccountRole; publicKey: string }[] = [];
  const secrets: string[] = [];
  const addSeed = (role: AccountRole, seed: string) => {
    const keypair = sdk.Keypair.fromSecret(seed);
    secrets.push(seed);
    signers.set(keypair.publicKey(), keypair);
    roles.push({ role, publicKey: keypair.publicKey() });
  };
  if (integrations.testnetSeeds.payer) {
    addSeed('payer', integrations.testnetSeeds.payer.reveal());
  }
  if (integrations.testnetSeeds.cashOut) {
    addSeed('cashout', integrations.testnetSeeds.cashOut.reveal());
  }
  const log = guardedLogger(secrets);

  const portalCashOut = integrations.moneygram?.cashOutWallet ?? null;
  const portalCashIn = integrations.moneygram?.cashInWallet ?? null;
  const cashOutSigner = roles.find((entry) => entry.role === 'cashout');
  if (
    portalCashOut &&
    cashOutSigner &&
    cashOutSigner.publicKey !== portalCashOut
  ) {
    throw new Error(
      'MONEYGRAM_CASHOUT_WALLET does not match STELLAR_TESTNET_CASHOUT_SECRET',
    );
  }
  if (portalCashOut && !cashOutSigner) {
    roles.push({ role: 'cashout', publicKey: portalCashOut });
  }
  if (portalCashIn) roles.push({ role: 'cashin', publicKey: portalCashIn });
  if (roles.length === 0) {
    throw new Error(
      'nothing to set up: set STELLAR_TESTNET_PAYER_SECRET, STELLAR_TESTNET_CASHOUT_SECRET or the MoneyGram wallet addresses',
    );
  }
  assertDistinctAccounts(roles);

  const server = new sdk.Horizon.Server(STELLAR_NETWORKS.testnet.horizonUrl);
  const root = await server.root();
  if (root.network_passphrase !== STELLAR_NETWORKS.testnet.passphrase) {
    throw new Error('Horizon is not testnet. Aborting.');
  }
  const usdc = new sdk.Asset(
    CIRCLE_USDC.testnet.code,
    CIRCLE_USDC.testnet.issuer,
  );

  const readState = async (entry: {
    role: AccountRole;
    publicKey: string;
  }): Promise<AccountState> => {
    const canSign = signers.has(entry.publicKey);
    try {
      const account = await server.loadAccount(entry.publicKey);
      const line = account.balances.find(
        (balance) =>
          'asset_code' in balance &&
          'asset_issuer' in balance &&
          balance.asset_code === usdc.getCode() &&
          balance.asset_issuer === usdc.getIssuer(),
      );
      return {
        ...entry,
        canSign,
        exists: true,
        hasUsdcTrustline: Boolean(line),
        usdcBalance: line ? line.balance : null,
      };
    } catch (error) {
      if (error instanceof sdk.NotFoundError) {
        return {
          ...entry,
          canSign,
          exists: false,
          hasUsdcTrustline: false,
          usdcBalance: null,
        };
      }
      throw error;
    }
  };

  const states = await Promise.all(roles.map(readState));
  const steps = planTestnetSetup(states);
  const results: Record<string, unknown>[] = [];
  for (const step of steps) {
    if (step.action === 'report') {
      results.push({ ...step });
      continue;
    }
    if (args.dryRun) {
      results.push({ ...step, dry_run: true });
      continue;
    }
    if (step.action === 'friendbot') {
      const funded = await server.friendbot(step.publicKey).call();
      results.push({ ...step, tx: funded.hash ?? null });
      continue;
    }
    const signer = signers.get(step.publicKey);
    if (!signer) throw new Error(`no signer for ${step.role}`);
    const account = await server.loadAccount(step.publicKey);
    const transaction = new sdk.TransactionBuilder(account, {
      fee: sdk.BASE_FEE,
      networkPassphrase: sdk.Networks.TESTNET,
    })
      .addOperation(sdk.Operation.changeTrust({ asset: usdc }))
      .setTimeout(90)
      .build();
    transaction.sign(signer);
    const submitted = await server.submitTransaction(transaction);
    results.push({
      ...step,
      tx: submitted.hash,
      explorer: `https://stellar.expert/explorer/testnet/tx/${submitted.hash}`,
    });
  }

  const after = args.dryRun ? states : await Promise.all(roles.map(readState));
  log(
    JSON.stringify(
      {
        network: 'testnet',
        dry_run: args.dryRun,
        usdc_issuer: CIRCLE_USDC.testnet.issuer,
        steps: results,
        accounts: after.map((state) => ({
          role: state.role,
          public_key: state.publicKey,
          exists: state.exists,
          usdc_trustline: state.hasUsdcTrustline,
          usdc_balance: state.usdcBalance,
        })),
        next: 'Fund the payer with testnet USDC from https://faucet.circle.com (Stellar testnet) before a USDC smoke run.',
      },
      null,
      2,
    ),
  );
}

void main()
  .catch((error: unknown) => {
    console.error(safeErrorText(error, 'testnet setup failed'));
    process.exitCode = 1;
  })
  .finally(() => {
    process.exit(process.exitCode ?? 0);
  });
