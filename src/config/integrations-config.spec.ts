import { inspect } from 'node:util';
import { randomTestKeypair } from '../testing/random-keypair';
import { ConfigError } from './config-error';
import {
  DFNS_SANDBOX_API_URL,
  MONEYGRAM_SANDBOX,
  assertWebhookHost,
  describeIntegrations,
  loadIntegrationsConfig,
} from './integrations-config';
import { RedactedSecret } from './redacted-secret';

const FAKE_PEM = [
  '-----BEGIN PRIVATE KEY-----',
  'not-a-real-key-only-shape-checked',
  '-----END PRIVATE KEY-----',
].join('\\n');

function moneygramEnv(
  overrides: Record<string, string> = {},
): NodeJS.ProcessEnv {
  return {
    MONEYGRAM_ENV: 'sandbox',
    MONEYGRAM_PUBLIC_KEY: `${MONEYGRAM_SANDBOX.publicKeyPrefix}example`,
    MONEYGRAM_SECRET_KEY: `${MONEYGRAM_SANDBOX.secretKeyPrefix}example`,
    ...overrides,
  };
}

describe('loadIntegrationsConfig', () => {
  it('leaves every integration off when nothing is set', () => {
    const config = loadIntegrationsConfig({}, 'testnet');
    expect(config.moneygram).toBeNull();
    expect(config.dfns).toBeNull();
    expect(config.stellarToml).toBeNull();
    expect(config.testnetSeeds).toEqual({ payer: null, cashOut: null });
    expect(describeIntegrations(config)).toEqual({
      moneygram: 'off',
      dfns: 'off',
      stellar_toml: 'off',
      testnet_seeds: [],
    });
  });

  describe('MoneyGram', () => {
    it('loads sandbox defaults and redacts the secret key', () => {
      const cashOut = randomTestKeypair().publicKey;
      const config = loadIntegrationsConfig(
        moneygramEnv({
          MONEYGRAM_WEBHOOK_HOST: 'Stellar-Sandbox.Example.com',
          MONEYGRAM_CASHOUT_WALLET: cashOut,
        }),
        'testnet',
      );
      expect(config.moneygram).toMatchObject({
        environment: 'sandbox',
        apiBase: MONEYGRAM_SANDBOX.apiBase,
        webhookVerifyKey: MONEYGRAM_SANDBOX.webhookVerifyKey,
        webhookHost: 'stellar-sandbox.example.com',
        cashOutWallet: cashOut,
        cashInWallet: null,
      });
      expect(config.moneygram?.secretKey.reveal()).toBe(
        `${MONEYGRAM_SANDBOX.secretKeyPrefix}example`,
      );
      const printed = [
        JSON.stringify(config),
        inspect(config, { depth: 5 }),
        `${String(config.moneygram?.secretKey)}`,
      ].join(' ');
      expect(printed).not.toContain('ramps_sk_sbox_example');
    });

    it.each([
      [{ MONEYGRAM_ENV: 'production' }, /must be sandbox/],
      [
        { MONEYGRAM_API_BASE: 'https://extramps.moneygram.com/api' },
        /MONEYGRAM_API_BASE must be/,
      ],
      [
        { MONEYGRAM_PUBLIC_KEY: 'ramps_pk_live_example' },
        /MONEYGRAM_PUBLIC_KEY must start/,
      ],
      [
        { MONEYGRAM_SECRET_KEY: 'ramps_sk_live_example' },
        /MONEYGRAM_SECRET_KEY must start/,
      ],
      [
        { MONEYGRAM_WEBHOOK_VERIFY_KEY: randomTestKeypair().publicKey },
        /published sandbox webhook key/,
      ],
      [{ MONEYGRAM_CASHIN_WALLET: 'GNOTAKEY' }, /Stellar account id/],
    ])('refuses %p', (override, message) => {
      expect(() =>
        loadIntegrationsConfig(moneygramEnv(override), 'testnet'),
      ).toThrow(message);
    });

    it('requires the whole block once any variable is set', () => {
      expect(() =>
        loadIntegrationsConfig({ MONEYGRAM_ENV: 'sandbox' }, 'testnet'),
      ).toThrow(ConfigError);
    });

    it('refuses MoneyGram sandbox on mainnet', () => {
      expect(() => loadIntegrationsConfig(moneygramEnv(), 'mainnet')).toThrow(
        /STELLAR_NETWORK=testnet/,
      );
    });
  });

  describe('assertWebhookHost', () => {
    it.each([
      'https://example.com',
      'example.com:8443',
      'example.com/hook',
      '203.0.113.7',
      'localhost',
      'exa mple.com',
    ])('refuses %s', (host) => {
      expect(() => assertWebhookHost('HOST', host)).toThrow(ConfigError);
    });

    it('accepts a bare host name', () => {
      expect(assertWebhookHost('HOST', 'api.beekle.io')).toBe('api.beekle.io');
    });
  });

  describe('DFNS', () => {
    const dfnsEnv = (overrides: Record<string, string> = {}) => ({
      DFNS_ORG_ID: 'or-test-sandbox-org',
      DFNS_SERVICE_ACCOUNT_TOKEN: 'token-value',
      DFNS_CRED_ID: 'cr-example',
      DFNS_PRIVATE_KEY: FAKE_PEM,
      ...overrides,
    });

    it('loads the sandbox API with redacted credentials', () => {
      const config = loadIntegrationsConfig(dfnsEnv(), 'testnet');
      expect(config.dfns?.apiUrl).toBe(DFNS_SANDBOX_API_URL);
      expect(config.dfns?.orgId).toBe('or-test-sandbox-org');
      expect(config.dfns?.privateKey.reveal()).toContain('\n');
      expect(JSON.stringify(config)).not.toContain('token-value');
    });

    it('loads the Europe production API for testnet wallets', () => {
      const config = loadIntegrationsConfig(
        dfnsEnv({ DFNS_API_URL: 'https://api.dfns.io' }),
        'testnet',
      );
      expect(config.dfns?.apiUrl).toBe('https://api.dfns.io');
    });

    it('refuses an unknown DFNS API URL', () => {
      expect(() =>
        loadIntegrationsConfig(
          dfnsEnv({ DFNS_API_URL: 'https://api.uae.dfns.io' }),
          'testnet',
        ),
      ).toThrow(/DFNS_API_URL must be one of/);
    });

    it('refuses a private key that is not PEM', () => {
      expect(() =>
        loadIntegrationsConfig(dfnsEnv({ DFNS_PRIVATE_KEY: 'abc' }), 'testnet'),
      ).toThrow(/PEM/);
    });
  });

  describe('stellar.toml', () => {
    it('validates the signing key, accounts and documentation', () => {
      const signer = randomTestKeypair();
      const other = randomTestKeypair().publicKey;
      const config = loadIntegrationsConfig(
        {
          STELLAR_TOML_SIGNING_KEY: signer.publicKey,
          STELLAR_TOML_SIGNING_SECRET: signer.secret,
          STELLAR_TOML_ACCOUNTS: ` ${other} , `,
          STELLAR_TOML_ORG_NAME: 'Beekle Technologies Limited',
          STELLAR_TOML_ORG_URL: 'https://beekle.io',
          STELLAR_TOML_ORG_OFFICIAL_EMAIL: 'hello@beekle.io',
        },
        'testnet',
      );
      expect(config.stellarToml).toMatchObject({
        signingKey: signer.publicKey,
        accounts: [other],
        orgName: 'Beekle Technologies Limited',
      });
      expect(config.stellarToml?.signingSecret).toBeInstanceOf(RedactedSecret);
      expect(JSON.stringify(config)).not.toContain(signer.secret);
    });

    it('refuses a signing secret that does not match the key', () => {
      expect(() =>
        loadIntegrationsConfig(
          {
            STELLAR_TOML_SIGNING_KEY: randomTestKeypair().publicKey,
            STELLAR_TOML_SIGNING_SECRET: randomTestKeypair().secret,
          },
          'testnet',
        ),
      ).toThrow(/does not match/);
    });

    it('refuses a signing secret on mainnet', () => {
      const signer = randomTestKeypair();
      expect(() =>
        loadIntegrationsConfig(
          {
            STELLAR_TOML_SIGNING_KEY: signer.publicKey,
            STELLAR_TOML_SIGNING_SECRET: signer.secret,
          },
          'mainnet',
        ),
      ).toThrow(/refused outside testnet/);
    });

    it('refuses an http org URL and a quoted org name', () => {
      const key = randomTestKeypair().publicKey;
      expect(() =>
        loadIntegrationsConfig(
          {
            STELLAR_TOML_SIGNING_KEY: key,
            STELLAR_TOML_ORG_URL: 'http://beekle.io',
          },
          'testnet',
        ),
      ).toThrow(/https/);
      expect(() =>
        loadIntegrationsConfig(
          { STELLAR_TOML_SIGNING_KEY: key, STELLAR_TOML_ORG_NAME: 'a"b' },
          'testnet',
        ),
      ).toThrow(/quotes/);
    });
  });

  describe('testnet seeds', () => {
    it('accepts valid seeds on testnet and lists them by role only', () => {
      const payer = randomTestKeypair().secret;
      const config = loadIntegrationsConfig(
        { STELLAR_TESTNET_PAYER_SECRET: payer },
        'testnet',
      );
      expect(config.testnetSeeds.payer?.reveal()).toBe(payer);
      expect(describeIntegrations(config).testnet_seeds).toEqual(['payer']);
      expect(inspect(config, { depth: 5 })).not.toContain(payer);
    });

    it('refuses seeds on mainnet', () => {
      expect(() =>
        loadIntegrationsConfig(
          { STELLAR_TESTNET_CASHOUT_SECRET: randomTestKeypair().secret },
          'mainnet',
        ),
      ).toThrow(/only accepted when STELLAR_NETWORK=testnet/);
    });

    it('refuses a seed with a bad checksum without echoing it', () => {
      const seed = randomTestKeypair().secret;
      const broken = `${seed.slice(0, -1)}${seed.endsWith('A') ? 'B' : 'A'}`;
      let message = '';
      try {
        loadIntegrationsConfig(
          { STELLAR_TESTNET_PAYER_SECRET: broken },
          'testnet',
        );
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/not a valid Stellar secret seed/);
      expect(message).not.toContain(broken);
    });
  });
});
