import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ED25519_PUBLIC_VERSION = 6 << 3;
const ED25519_SECRET_SEED_VERSION = 18 << 3;
/** PKCS#8 DER prefix for a raw 32-byte Ed25519 private key (RFC 8410). */
const ED25519_PKCS8_PREFIX = Buffer.from(
  '302e020100300506032b657004220420',
  'hex',
);

/** Ed25519 account id (G...) check, without loading the Stellar SDK. */
export function isValidEd25519PublicKey(value: string): boolean {
  if (!/^G[A-Z2-7]{55}$/.test(value)) return false;
  const decoded = decodeBase32(value);
  if (!decoded || decoded.length !== 35) return false;
  if (decoded[0] !== ED25519_PUBLIC_VERSION) return false;
  const payload = decoded.subarray(0, 33);
  const checksum = decoded.readUInt16LE(33);
  return crc16xmodem(payload) === checksum;
}

function decodeSecretSeed(value: string): Buffer | null {
  if (!/^S[A-Z2-7]{55}$/.test(value)) return null;
  const decoded = decodeBase32(value);
  if (!decoded || decoded.length !== 35) return null;
  if (decoded[0] !== ED25519_SECRET_SEED_VERSION) return null;
  const payload = decoded.subarray(0, 33);
  if (crc16xmodem(payload) !== decoded.readUInt16LE(33)) return null;
  return decoded.subarray(1, 33);
}

/** Ed25519 secret seed (S...) check, without loading the Stellar SDK. */
export function isValidEd25519SecretSeed(value: string): boolean {
  return decodeSecretSeed(value) !== null;
}

/**
 * Account id for a secret seed, derived with node:crypto. Returns null for an
 * invalid seed. The seed never leaves this function.
 */
export function publicKeyFromSecretSeed(value: string): string | null {
  const seed = decodeSecretSeed(value);
  if (!seed) return null;
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' });
  if (typeof jwk.x !== 'string') return null;
  return encodePublicKey(Buffer.from(jwk.x, 'base64url'));
}

/**
 * A syntactically valid account id with a discarded random payload.
 * No seed is created or returned. The address is not funded and is not spendable.
 */
export function randomWatchOnlyPublicKey(): string {
  return encodePublicKey(randomBytes(32));
}

function encodePublicKey(raw: Buffer): string {
  return encodeVersioned(ED25519_PUBLIC_VERSION, raw);
}

/** Encodes a raw 32-byte Ed25519 seed as S...; used by tests to make throwaway keys. */
export function encodeSecretSeed(raw: Buffer): string {
  if (raw.length !== 32) throw new Error('seed must be 32 bytes');
  return encodeVersioned(ED25519_SECRET_SEED_VERSION, raw);
}

function encodeVersioned(version: number, raw: Buffer): string {
  const versioned = Buffer.concat([Buffer.from([version]), raw]);
  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc16xmodem(versioned), 0);
  return encodeBase32(Buffer.concat([versioned, checksum]));
}

function crc16xmodem(buffer: Buffer): number {
  let crc = 0x0000;
  for (const byte of buffer) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(input: string): Buffer | null {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of input) {
    const index = ALPHABET.indexOf(character);
    if (index < 0) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
