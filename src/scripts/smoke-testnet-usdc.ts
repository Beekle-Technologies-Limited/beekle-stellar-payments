import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { loadIntegrationsConfig } from '../config/integrations-config';
import { loadEnvFile } from '../config/load-env-file';
import { IntentService } from '../intents/intent.service';
import { MerchantService } from '../merchants/merchant.service';
import { ObserverService } from '../observer/observer.service';
import { CIRCLE_USDC } from '../stellar/known-assets';
import { STELLAR_NETWORKS } from '../stellar/networks';
import { verifyWebhookSignature } from '../webhooks/signature';
import { WebhookService } from '../webhooks/webhook.service';
import { guardedLogger, safeErrorText } from './seed-guard';
import {
  buildUsdcEvidence,
  evidenceFileName,
  isTransactionHash,
  parseUsdcSmokeArgs,
  payerBlocker,
  type HorizonBalance,
} from './usdc-smoke-evidence';

/**
 * Opt-in Circle testnet USDC smoke:
 * 1. a fresh receiver account is created and given a USDC trustline (its seed
 *    stays in memory and is discarded),
 * 2. a payment intent is created for that receiver,
 * 3. the configured payer sends testnet USDC with the intent memo,
 * 4. the observer recognises it, the ledger posts journals, a signed webhook
 *    is delivered to a local listener, and a replay changes nothing,
 * 5. evidence is written to evidence/usdc-testnet-<timestamp>.json.
 *
 * Needs STELLAR_TESTNET_PAYER_SECRET for a testnet account holding Circle
 * testnet USDC, and a MySQL database whose name ends in _smoke or _test (its
 * tables are truncated). Prints public keys and hashes only.
 *
 * Usage: npm run smoke:testnet:usdc -- [--settings-file .env] [--amount 1] [--evidence-dir evidence]
 */
const SMOKE_TABLES = [
  'webhook_deliveries',
  'review_cases',
  'ledger_entries',
  'ledger_balances',
  'ledger_accounts',
  'stellar_observations',
  'reconciliation_findings',
  'audit_events',
  'demo_receivers',
  'observer_cursors',
  'payment_intents',
  'merchants',
];

type Hook = {
  server: Server;
  url: string;
  bodies: string[];
  signatures: string[];
};

function listen(): Promise<Hook> {
  const bodies: string[] = [];
  const signatures: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      const header = request.headers['beekle-signature'];
      signatures.push(Array.isArray(header) ? header[0] : (header ?? ''));
      response.writeHead(200);
      response.end('ok');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        server,
        url: `http://127.0.0.1:${port}/hook`,
        bodies,
        signatures,
      });
    });
  });
}

function pinSmokeEnvironment(): void {
  const dbName = (process.env.SMOKE_DB_NAME ?? 'beekle_stellar_smoke').trim();
  if (!/^[A-Za-z0-9_]+_(smoke|test)$/.test(dbName)) {
    throw new Error(
      'SMOKE_DB_NAME must end in _smoke or _test; the smoke truncates its tables',
    );
  }
  process.env.DB_NAME = dbName;
  process.env.DB_HOST ??= '127.0.0.1';
  process.env.DB_PORT ??= '3306';
  process.env.STELLAR_NETWORK = 'testnet';
  process.env.STELLAR_ALLOW_MAINNET = 'false';
  process.env.STELLAR_NETWORK_PASSPHRASE = STELLAR_NETWORKS.testnet.passphrase;
  process.env.STELLAR_HORIZON_URL = STELLAR_NETWORKS.testnet.horizonUrl;
  process.env.STELLAR_HORIZON_ALLOW_UNOFFICIAL = 'false';
  process.env.ACCEPTED_ASSETS = `USDC:${CIRCLE_USDC.testnet.issuer}`;
  process.env.OBSERVER_ENABLED = 'false';
  process.env.WEBHOOK_WORKER_ENABLED = 'false';
  process.env.EXPIRY_WORKER_ENABLED = 'false';
  process.env.WEBHOOK_HOST_ALLOWLIST = '127.0.0.1';
  process.env.WEBHOOK_ALLOW_PUBLIC_HTTPS = 'false';
  process.env.DEMO_OPEN_REGISTRATION = 'true';
  process.env.DB_MIGRATE_ON_BOOT = 'false';
  process.env.NODE_ENV = 'development';
  process.env.WEBHOOK_SECRETS_DEV_MODE = 'local';
  delete process.env.WEBHOOK_ENCRYPTION_KEY;
}

async function main(): Promise<void> {
  const args = parseUsdcSmokeArgs(process.argv.slice(2));
  loadEnvFile(args.settingsFile);
  pinSmokeEnvironment();
  const integrations = loadIntegrationsConfig(process.env, 'testnet');
  const payerSeed = integrations.testnetSeeds.payer;
  if (!payerSeed) {
    console.log(
      'BLOCKER STELLAR_TESTNET_PAYER_SECRET is not set. Nothing was submitted.',
    );
    process.exitCode = 2;
    return;
  }

  const sdk = await import('@stellar/stellar-sdk');
  if (sdk.Networks.TESTNET !== STELLAR_NETWORKS.testnet.passphrase) {
    throw new Error('SDK testnet passphrase does not match the pinned value');
  }
  const payer = sdk.Keypair.fromSecret(payerSeed.reveal());
  const receiver = sdk.Keypair.random();
  const log = guardedLogger([payerSeed.reveal(), receiver.secret()]);
  const startedAt = new Date();

  const server = new sdk.Horizon.Server(STELLAR_NETWORKS.testnet.horizonUrl);
  const root = await server.root();
  if (root.network_passphrase !== STELLAR_NETWORKS.testnet.passphrase) {
    throw new Error('Horizon is not testnet. Aborting.');
  }
  const usdc = new sdk.Asset(
    CIRCLE_USDC.testnet.code,
    CIRCLE_USDC.testnet.issuer,
  );
  log(`horizon testnet ledger ${root.history_latest_ledger}`);
  log(`payer ${payer.publicKey()}`);

  let payerExists = true;
  let payerBalances: HorizonBalance[] = [];
  try {
    const account = await server.loadAccount(payer.publicKey());
    payerBalances = account.balances;
  } catch (error) {
    if (!(error instanceof sdk.NotFoundError)) throw error;
    payerExists = false;
  }
  const blocker = payerBlocker({
    exists: payerExists,
    balances: payerBalances,
    issuer: CIRCLE_USDC.testnet.issuer,
    amount: args.amount,
  });
  if (blocker) {
    log(`BLOCKER ${blocker}. Nothing was submitted.`);
    process.exitCode = 2;
    return;
  }

  // Receiver: fund, then trust USDC. The seed is never stored or printed.
  let receiverFundTx: string | null = null;
  try {
    const funded = await server.friendbot(receiver.publicKey()).call();
    receiverFundTx = isTransactionHash(funded.hash) ? funded.hash : null;
  } catch {
    const payerAccount = await server.loadAccount(payer.publicKey());
    const create = new sdk.TransactionBuilder(payerAccount, {
      fee: sdk.BASE_FEE,
      networkPassphrase: sdk.Networks.TESTNET,
    })
      .addOperation(
        sdk.Operation.createAccount({
          destination: receiver.publicKey(),
          startingBalance: '2',
        }),
      )
      .setTimeout(90)
      .build();
    create.sign(payer);
    receiverFundTx = (await server.submitTransaction(create)).hash;
  }
  log(`receiver ${receiver.publicKey()} funded tx ${receiverFundTx ?? 'n/a'}`);
  const receiverAccount = await server.loadAccount(receiver.publicKey());
  const trust = new sdk.TransactionBuilder(receiverAccount, {
    fee: sdk.BASE_FEE,
    networkPassphrase: sdk.Networks.TESTNET,
  })
    .addOperation(sdk.Operation.changeTrust({ asset: usdc }))
    .setTimeout(90)
    .build();
  trust.sign(receiver);
  const receiverTrustlineTx = (await server.submitTransaction(trust)).hash;
  log(`receiver USDC trustline tx ${receiverTrustlineTx}`);

  const hook = await listen();
  const webhookSecret = randomBytes(24).toString('hex');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  try {
    const dataSource = app.get(DataSource);
    await dataSource.runMigrations();
    await dataSource.query('SET FOREIGN_KEY_CHECKS=0');
    for (const table of SMOKE_TABLES) {
      await dataSource.query(`TRUNCATE TABLE ${table}`);
    }
    await dataSource.query('SET FOREIGN_KEY_CHECKS=1');

    const merchants = app.get(MerchantService);
    const intents = app.get(IntentService);
    const observer = app.get(ObserverService);
    const webhooks = app.get(WebhookService);
    const created = await merchants.create({
      name: 'USDC smoke receiver',
      stellarDestination: receiver.publicKey(),
      webhookUrl: hook.url,
      webhookSecret,
      openRegistration: true,
    });
    const intent = (
      await intents.create(created.merchant, {
        idempotencyKey: `usdc-smoke-${startedAt.getTime()}`,
        amount: args.amount,
        assetCode: CIRCLE_USDC.testnet.code,
        assetIssuer: CIRCLE_USDC.testnet.issuer,
        merchantOrderRef: 'usdc-testnet-smoke',
        expiresInSeconds: 1800,
      })
    ).intent;
    log(`intent ${intent.id} memo ${intent.memo}`);

    const payerAccount = await server.loadAccount(payer.publicKey());
    const payment = new sdk.TransactionBuilder(payerAccount, {
      fee: sdk.BASE_FEE,
      networkPassphrase: sdk.Networks.TESTNET,
    })
      .addOperation(
        sdk.Operation.payment({
          destination: receiver.publicKey(),
          asset: usdc,
          amount: args.amount,
        }),
      )
      .addMemo(sdk.Memo.text(intent.memo))
      .setTimeout(90)
      .build();
    payment.sign(payer);
    const submitted = await server.submitTransaction(payment);
    log(`USDC payment tx ${submitted.hash}`);

    let statusAfterObserve = '';
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await observer.pollOnce();
      statusAfterObserve = (await intents.getPublic(intent.id)).status;
      if (statusAfterObserve === 'CREDITED') break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    await webhooks.processDue();
    await observer.pollOnce();
    const afterReplay = await intents.getPublic(intent.id);

    const observationRows: { transaction_hash: string }[] =
      await dataSource.query(
        'SELECT transaction_hash FROM stellar_observations WHERE intent_id = ?',
        [intent.id],
      );
    const journalRows: { journal_id: string }[] = await dataSource.query(
      'SELECT DISTINCT journal_id FROM ledger_entries WHERE intent_id = ? ORDER BY journal_id',
      [intent.id],
    );
    const nowSeconds = Math.floor(Date.now() / 1000);
    const eventTypes = hook.bodies.map(
      (body) => (JSON.parse(body) as { type?: string }).type ?? 'unknown',
    );
    const signatureVerified =
      hook.bodies.length > 0 &&
      hook.bodies.every((body, index) =>
        verifyWebhookSignature({
          secret: webhookSecret,
          header: hook.signatures[index],
          body,
          nowSeconds,
        }),
      );

    const evidence = buildUsdcEvidence({
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      horizonLatestLedger: Number(root.history_latest_ledger),
      payer: payer.publicKey(),
      receiver: receiver.publicKey(),
      issuer: CIRCLE_USDC.testnet.issuer,
      amount: args.amount,
      receiverFundTx,
      receiverTrustlineTx,
      paymentTx: submitted.hash,
      paymentLedger:
        typeof submitted.ledger === 'number' ? submitted.ledger : null,
      intentId: intent.id,
      intentMemo: intent.memo,
      intentStatusAfterObserve: statusAfterObserve,
      intentStatusAfterReplay: afterReplay.status,
      recognizedAmount: String(afterReplay.recognizedAmount),
      observationTxHashes: observationRows.map((row) => row.transaction_hash),
      journalIds: journalRows.map((row) => row.journal_id),
      webhook: {
        deliveries: hook.bodies.length,
        eventTypes,
        signatureVerified,
      },
    });
    const text = JSON.stringify(evidence, null, 2);
    log(text);
    mkdirSync(args.evidenceDir, { recursive: true });
    const path = join(args.evidenceDir, evidenceFileName(startedAt));
    writeFileSync(path, `${text}\n`, { mode: 0o644 });
    log(`evidence written to ${path}`);
    if (!evidence.passed) process.exitCode = 1;
  } finally {
    hook.server.close();
    await app.close();
  }
}

void main()
  .catch((error: unknown) => {
    console.error(safeErrorText(error, 'USDC smoke failed'));
    process.exitCode = 1;
  })
  .finally(() => {
    process.exit(process.exitCode ?? 0);
  });
