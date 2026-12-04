import { isIP } from 'node:net';
import type { StellarNetworkName } from '../stellar/networks';
import {
  isValidEd25519PublicKey,
  isValidEd25519SecretSeed,
  publicKeyFromSecretSeed,
} from '../stellar/strkey';
import { ConfigError } from './config-error';
import { RedactedSecret } from './redacted-secret';

/**
 * Sandbox credentials and public settings for the partner integrations
 * (MoneyGram Ramps, DFNS) and for this service's stellar.toml.
 *
 * Every block is optional: when none of its variables are set, the block is
 * `null` and the feature stays off. When any variable of a block is set, the
 * whole block is validated. Secrets are wrapped in RedactedSecret.
 *
 * Sandbox-only guards:
 * - MoneyGram production and DFNS production are refused in this build.
 * - Testnet seeds (`STELLAR_TESTNET_*_SECRET`) are refused unless the
 *   Stellar network is testnet.
 * - A sandbox key prefix must match the sandbox environment.
 */

export const MONEYGRAM_SANDBOX = {
  apiBase: 'https://playground.xramps.moneygram.com/api',
  /** Published Ed25519 key MoneyGram uses to sign sandbox (playground) webhooks. */
  webhookVerifyKey: 'GCSESAP5ILVM6CWIEGK2SDOCQU7PHVFYYT7JNKRDAQNVQWKD5YEE5ZJ4',
  publicKeyPrefix: 'ramps_pk_sbox_',
  secretKeyPrefix: 'ramps_sk_sbox_',
} as const;

export const DFNS_SANDBOX_API_URL = 'https://api.dfns-sandbox.io';
/** Europe production DFNS API. Allowed with STELLAR_NETWORK=testnet for StellarTestnet wallets. */
export const DFNS_PROD_API_URL = 'https://api.dfns.io';
export const DFNS_ALLOWED_API_URLS = [
  DFNS_SANDBOX_API_URL,
  DFNS_PROD_API_URL,
] as const;

export type MoneyGramConfig = {
  environment: 'sandbox';
  apiBase: string;
  publicKey: string;
  secretKey: RedactedSecret;
  webhookVerifyKey: string;
  webhookHost: string | null;
  cashOutWallet: string | null;
  cashInWallet: string | null;
};

export type DfnsConfig = {
  apiUrl: string;
  orgId: string;
  serviceAccountToken: RedactedSecret;
  credentialId: string;
  privateKey: RedactedSecret;
};

export type StellarTomlConfig = {
  signingKey: string;
  accounts: string[];
  orgName: string | null;
  orgUrl: string | null;
  orgOfficialEmail: string | null;
  /** Present only when the signing seed is configured for SEP-10 or SEP-7 signing. */
  signingSecret: RedactedSecret | null;
};

export type TestnetSeeds = {
  payer: RedactedSecret | null;
  cashOut: RedactedSecret | null;
};

export type IntegrationsConfig = {
  moneygram: MoneyGramConfig | null;
  dfns: DfnsConfig | null;
  stellarToml: StellarTomlConfig | null;
  testnetSeeds: TestnetSeeds;
};

const MONEYGRAM_KEYS = [
  'MONEYGRAM_ENV',
  'MONEYGRAM_API_BASE',
  'MONEYGRAM_PUBLIC_KEY',
  'MONEYGRAM_SECRET_KEY',
  'MONEYGRAM_WEBHOOK_VERIFY_KEY',
  'MONEYGRAM_WEBHOOK_HOST',
  'MONEYGRAM_CASHOUT_WALLET',
  'MONEYGRAM_CASHIN_WALLET',
];

const DFNS_KEYS = [
  'DFNS_API_URL',
  'DFNS_ORG_ID',
  'DFNS_SERVICE_ACCOUNT_TOKEN',
  'DFNS_CRED_ID',
  'DFNS_PRIVATE_KEY',
];

const TOML_KEYS = [
  'STELLAR_TOML_SIGNING_KEY',
  'STELLAR_TOML_SIGNING_SECRET',
  'STELLAR_TOML_ACCOUNTS',
  'STELLAR_TOML_ORG_NAME',
  'STELLAR_TOML_ORG_URL',
  'STELLAR_TOML_ORG_OFFICIAL_EMAIL',
];

function value(env: NodeJS.ProcessEnv, key: string): string | null {
  const raw = env[key];
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function need(env: NodeJS.ProcessEnv, key: string, block: string): string {
  const found = value(env, key);
  if (!found) {
    throw new ConfigError(
      `${key} is required when any ${block} variable is set`,
    );
  }
  return found;
}

function anySet(env: NodeJS.ProcessEnv, keys: string[]): boolean {
  return keys.some((key) => value(env, key) !== null);
}

function publicAccount(key: string, raw: string): string {
  if (!isValidEd25519PublicKey(raw)) {
    throw new ConfigError(`${key} must be a Stellar account id (G...)`);
  }
  return raw;
}

function optionalPublicAccount(
  env: NodeJS.ProcessEnv,
  key: string,
): string | null {
  const raw = value(env, key);
  return raw ? publicAccount(key, raw) : null;
}

/**
 * Accepts a bare host name the organisation owns, which is what MoneyGram
 * registers for webhook signatures: no scheme, path, port, IP address, or
 * single-label name.
 */
export function assertWebhookHost(key: string, raw: string): string {
  const host = raw.toLowerCase();
  if (
    host.includes('/') ||
    host.includes(':') ||
    host.includes('?') ||
    isIP(host) !== 0 ||
    !/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
      host,
    )
  ) {
    throw new ConfigError(
      `${key} must be a fully qualified host name only, for example stellar-sandbox.example.com`,
    );
  }
  return host;
}

function secretSeed(key: string, raw: string): RedactedSecret {
  if (!isValidEd25519SecretSeed(raw)) {
    throw new ConfigError(`${key} is not a valid Stellar secret seed`);
  }
  return new RedactedSecret(raw);
}

function loadMoneyGram(
  env: NodeJS.ProcessEnv,
  network: StellarNetworkName,
): MoneyGramConfig | null {
  if (!anySet(env, MONEYGRAM_KEYS)) return null;
  const environment = need(env, 'MONEYGRAM_ENV', 'MONEYGRAM_*');
  if (environment !== 'sandbox') {
    throw new ConfigError(
      'MONEYGRAM_ENV must be sandbox. Production MoneyGram keys are not accepted by this build.',
    );
  }
  if (network !== 'testnet') {
    throw new ConfigError(
      'MoneyGram sandbox settles on Stellar testnet. Set STELLAR_NETWORK=testnet.',
    );
  }
  const apiBase = (
    value(env, 'MONEYGRAM_API_BASE') ?? MONEYGRAM_SANDBOX.apiBase
  ).replace(/\/+$/, '');
  if (apiBase !== MONEYGRAM_SANDBOX.apiBase) {
    throw new ConfigError(
      `MONEYGRAM_API_BASE must be ${MONEYGRAM_SANDBOX.apiBase} in sandbox`,
    );
  }
  const publicKey = need(env, 'MONEYGRAM_PUBLIC_KEY', 'MONEYGRAM_*');
  if (!publicKey.startsWith(MONEYGRAM_SANDBOX.publicKeyPrefix)) {
    throw new ConfigError(
      `MONEYGRAM_PUBLIC_KEY must start with ${MONEYGRAM_SANDBOX.publicKeyPrefix}`,
    );
  }
  const secretKey = need(env, 'MONEYGRAM_SECRET_KEY', 'MONEYGRAM_*');
  if (!secretKey.startsWith(MONEYGRAM_SANDBOX.secretKeyPrefix)) {
    throw new ConfigError(
      `MONEYGRAM_SECRET_KEY must start with ${MONEYGRAM_SANDBOX.secretKeyPrefix}`,
    );
  }
  const webhookVerifyKey =
    value(env, 'MONEYGRAM_WEBHOOK_VERIFY_KEY') ??
    MONEYGRAM_SANDBOX.webhookVerifyKey;
  if (webhookVerifyKey !== MONEYGRAM_SANDBOX.webhookVerifyKey) {
    throw new ConfigError(
      'MONEYGRAM_WEBHOOK_VERIFY_KEY does not match the published sandbox webhook key',
    );
  }
  const host = value(env, 'MONEYGRAM_WEBHOOK_HOST');
  return {
    environment: 'sandbox',
    apiBase,
    publicKey,
    secretKey: new RedactedSecret(secretKey),
    webhookVerifyKey,
    webhookHost: host
      ? assertWebhookHost('MONEYGRAM_WEBHOOK_HOST', host)
      : null,
    cashOutWallet: optionalPublicAccount(env, 'MONEYGRAM_CASHOUT_WALLET'),
    cashInWallet: optionalPublicAccount(env, 'MONEYGRAM_CASHIN_WALLET'),
  };
}

function loadDfns(
  env: NodeJS.ProcessEnv,
  network: StellarNetworkName,
): DfnsConfig | null {
  if (!anySet(env, DFNS_KEYS)) return null;
  const apiUrl = (value(env, 'DFNS_API_URL') ?? DFNS_SANDBOX_API_URL).replace(
    /\/+$/,
    '',
  );
  if (!(DFNS_ALLOWED_API_URLS as readonly string[]).includes(apiUrl)) {
    throw new ConfigError(
      `DFNS_API_URL must be one of ${DFNS_ALLOWED_API_URLS.join(', ')}`,
    );
  }
  if (network !== 'testnet') {
    throw new ConfigError(
      'DFNS settlement is only used with STELLAR_NETWORK=testnet in this build',
    );
  }
  const orgId = need(env, 'DFNS_ORG_ID', 'DFNS_*');
  if (!/^or-[a-z0-9-]+$/i.test(orgId)) {
    throw new ConfigError(
      'DFNS_ORG_ID must look like a DFNS organisation id (or-...)',
    );
  }
  const token = need(env, 'DFNS_SERVICE_ACCOUNT_TOKEN', 'DFNS_*');
  const credentialId = need(env, 'DFNS_CRED_ID', 'DFNS_*');
  const privateKey = need(env, 'DFNS_PRIVATE_KEY', 'DFNS_*').replace(
    /\\n/g,
    '\n',
  );
  if (
    !/-----BEGIN (RSA |EC )?PRIVATE KEY-----/.test(privateKey) ||
    !/-----END (RSA |EC )?PRIVATE KEY-----/.test(privateKey)
  ) {
    throw new ConfigError('DFNS_PRIVATE_KEY must be a PEM private key');
  }
  return {
    apiUrl,
    orgId,
    serviceAccountToken: new RedactedSecret(token),
    credentialId,
    privateKey: new RedactedSecret(privateKey),
  };
}

function loadStellarToml(
  env: NodeJS.ProcessEnv,
  network: StellarNetworkName,
): StellarTomlConfig | null {
  if (!anySet(env, TOML_KEYS)) return null;
  const signingKey = publicAccount(
    'STELLAR_TOML_SIGNING_KEY',
    need(env, 'STELLAR_TOML_SIGNING_KEY', 'STELLAR_TOML_*'),
  );
  const accounts = (value(env, 'STELLAR_TOML_ACCOUNTS') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => publicAccount('STELLAR_TOML_ACCOUNTS', entry));
  const orgUrl = value(env, 'STELLAR_TOML_ORG_URL');
  if (orgUrl && !/^https:\/\/[^\s"]+$/.test(orgUrl)) {
    throw new ConfigError('STELLAR_TOML_ORG_URL must be https');
  }
  const email = value(env, 'STELLAR_TOML_ORG_OFFICIAL_EMAIL');
  if (email && !/^[^\s@"]+@[^\s@"]+\.[^\s@"]+$/.test(email)) {
    throw new ConfigError(
      'STELLAR_TOML_ORG_OFFICIAL_EMAIL is not an email address',
    );
  }
  const orgName = value(env, 'STELLAR_TOML_ORG_NAME');
  if (orgName && /["\\\n]/.test(orgName)) {
    throw new ConfigError(
      'STELLAR_TOML_ORG_NAME must not contain quotes, backslashes or newlines',
    );
  }
  let signingSecret: RedactedSecret | null = null;
  const rawSecret = value(env, 'STELLAR_TOML_SIGNING_SECRET');
  if (rawSecret) {
    if (network !== 'testnet') {
      throw new ConfigError(
        'STELLAR_TOML_SIGNING_SECRET is refused outside testnet. A production signing key belongs in the custody provider.',
      );
    }
    signingSecret = secretSeed('STELLAR_TOML_SIGNING_SECRET', rawSecret);
    if (publicKeyFromSecretSeed(rawSecret) !== signingKey) {
      throw new ConfigError(
        'STELLAR_TOML_SIGNING_SECRET does not match STELLAR_TOML_SIGNING_KEY',
      );
    }
  }
  return {
    signingKey,
    accounts,
    orgName,
    orgUrl,
    orgOfficialEmail: email,
    signingSecret,
  };
}

function loadTestnetSeeds(
  env: NodeJS.ProcessEnv,
  network: StellarNetworkName,
): TestnetSeeds {
  const payer = value(env, 'STELLAR_TESTNET_PAYER_SECRET');
  const cashOut = value(env, 'STELLAR_TESTNET_CASHOUT_SECRET');
  if ((payer || cashOut) && network !== 'testnet') {
    throw new ConfigError(
      'STELLAR_TESTNET_*_SECRET is only accepted when STELLAR_NETWORK=testnet',
    );
  }
  return {
    payer: payer ? secretSeed('STELLAR_TESTNET_PAYER_SECRET', payer) : null,
    cashOut: cashOut
      ? secretSeed('STELLAR_TESTNET_CASHOUT_SECRET', cashOut)
      : null,
  };
}

export function loadIntegrationsConfig(
  env: NodeJS.ProcessEnv,
  network: StellarNetworkName,
): IntegrationsConfig {
  return {
    moneygram: loadMoneyGram(env, network),
    dfns: loadDfns(env, network),
    stellarToml: loadStellarToml(env, network),
    testnetSeeds: loadTestnetSeeds(env, network),
  };
}

/** Names only, for logs and health output. Never includes a value. */
export function describeIntegrations(config: IntegrationsConfig): {
  moneygram: 'off' | 'sandbox';
  dfns: 'off' | 'sandbox';
  stellar_toml: 'off' | 'on';
  testnet_seeds: string[];
} {
  const seeds: string[] = [];
  if (config.testnetSeeds.payer) seeds.push('payer');
  if (config.testnetSeeds.cashOut) seeds.push('cashout');
  return {
    moneygram: config.moneygram ? 'sandbox' : 'off',
    dfns: config.dfns ? 'sandbox' : 'off',
    stellar_toml: config.stellarToml ? 'on' : 'off',
    testnet_seeds: seeds,
  };
}
