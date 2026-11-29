import { randomBytes } from 'node:crypto';
import { encodeSecretSeed, publicKeyFromSecretSeed } from '../stellar/strkey';

/** A throwaway Ed25519 keypair for unit tests. Never funded, never stored. */
export function randomTestKeypair(): { publicKey: string; secret: string } {
  const secret = encodeSecretSeed(randomBytes(32));
  const publicKey = publicKeyFromSecretSeed(secret);
  if (!publicKey) throw new Error('could not derive a test public key');
  return { publicKey, secret };
}
