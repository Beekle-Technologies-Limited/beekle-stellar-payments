import { randomTestKeypair } from '../testing/random-keypair';
import { CIRCLE_USDC } from '../stellar/known-assets';
import { STELLAR_NETWORKS } from '../stellar/networks';
import { renderStellarToml } from './render-stellar-toml';

describe('renderStellarToml', () => {
  const signingKey = randomTestKeypair().publicKey;
  const account = randomTestKeypair().publicKey;

  it('renders network, accounts, documentation and accepted assets', () => {
    const text = renderStellarToml({
      passphrase: STELLAR_NETWORKS.testnet.passphrase,
      horizonUrl: STELLAR_NETWORKS.testnet.horizonUrl,
      acceptedAssets: [
        { code: 'XLM', issuer: null },
        { code: 'USDC', issuer: CIRCLE_USDC.testnet.issuer },
      ],
      toml: {
        signingKey,
        accounts: [account, signingKey],
        orgName: 'Beekle Technologies Limited',
        orgUrl: 'https://beekle.io',
        orgOfficialEmail: null,
        signingSecret: null,
      },
    });
    expect(text).toContain(
      'NETWORK_PASSPHRASE="Test SDF Network ; September 2015"',
    );
    expect(text).toContain(`SIGNING_KEY="${signingKey}"`);
    expect(text).toContain(`ACCOUNTS=["${signingKey}", "${account}"]`);
    expect(text).toContain('[DOCUMENTATION]');
    expect(text).toContain('ORG_NAME="Beekle Technologies Limited"');
    expect(text).not.toContain('ORG_OFFICIAL_EMAIL');
    expect(text.match(/\[\[CURRENCIES\]\]/g)).toHaveLength(1);
    expect(text).toContain(`issuer="${CIRCLE_USDC.testnet.issuer}"`);
    expect(text).toContain('anchor_asset="USD"');
    expect(text).not.toMatch(
      /TRANSFER_SERVER|WEB_AUTH_ENDPOINT|DIRECT_PAYMENT/,
    );
    expect(text.endsWith('\n')).toBe(true);
  });

  it('omits documentation when no organisation fields are set', () => {
    const text = renderStellarToml({
      passphrase: STELLAR_NETWORKS.testnet.passphrase,
      horizonUrl: STELLAR_NETWORKS.testnet.horizonUrl,
      acceptedAssets: [],
      toml: {
        signingKey,
        accounts: [],
        orgName: null,
        orgUrl: null,
        orgOfficialEmail: null,
        signingSecret: null,
      },
    });
    expect(text).not.toContain('[DOCUMENTATION]');
    expect(text).not.toContain('[[CURRENCIES]]');
  });
});
