import { CIRCLE_USDC } from './known-assets';
import {
  encodeSecretSeed,
  isValidEd25519PublicKey,
  isValidEd25519SecretSeed,
  publicKeyFromSecretSeed,
  randomWatchOnlyPublicKey,
} from './strkey';

describe('account ids', () => {
  it('accepts Circle issuers and a generated watch-only key', () => {
    expect(isValidEd25519PublicKey(CIRCLE_USDC.testnet.issuer)).toBe(true);
    expect(isValidEd25519PublicKey(CIRCLE_USDC.mainnet.issuer)).toBe(true);
    const generated = randomWatchOnlyPublicKey();
    expect(isValidEd25519PublicKey(generated)).toBe(true);
    const broken =
      generated.slice(0, -1) + (generated.endsWith('A') ? 'B' : 'A');
    expect(isValidEd25519PublicKey(broken)).toBe(false);
    expect(isValidEd25519PublicKey('not-a-key')).toBe(false);
  });
});

describe('secret seeds', () => {
  // RFC 8032 test vector 1: the public key for this seed is fixed, so the
  // derivation is checked against a published value rather than itself.
  const RFC8032_SEED = Buffer.from(
    '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
    'hex',
  );
  // Public key d75a9801...07511a from RFC 8032, encoded as an account id.
  const RFC8032_ACCOUNT =
    'GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR';

  it('derives the RFC 8032 public key from its seed', () => {
    const seed = encodeSecretSeed(RFC8032_SEED);
    expect(isValidEd25519SecretSeed(seed)).toBe(true);
    const derived = publicKeyFromSecretSeed(seed);
    expect(derived).not.toBeNull();
    expect(isValidEd25519PublicKey(derived as string)).toBe(true);
    expect(derived).toBe(RFC8032_ACCOUNT);
  });

  it('rejects a bad checksum, a public key and junk', () => {
    const seed = encodeSecretSeed(RFC8032_SEED);
    const broken = seed.slice(0, -1) + (seed.endsWith('A') ? 'B' : 'A');
    expect(isValidEd25519SecretSeed(broken)).toBe(false);
    expect(publicKeyFromSecretSeed(broken)).toBeNull();
    expect(isValidEd25519SecretSeed(CIRCLE_USDC.testnet.issuer)).toBe(false);
    expect(isValidEd25519SecretSeed('S123')).toBe(false);
  });

  it('refuses a seed of the wrong length', () => {
    expect(() => encodeSecretSeed(Buffer.alloc(31))).toThrow(/32 bytes/);
  });
});
