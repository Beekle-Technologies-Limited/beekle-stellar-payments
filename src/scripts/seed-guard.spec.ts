import { randomTestKeypair } from '../testing/random-keypair';
import { containsSeed, guardedLogger, safeErrorText } from './seed-guard';

describe('seed guard', () => {
  const seed = randomTestKeypair().secret;

  it('detects seed-shaped text', () => {
    expect(containsSeed(`value ${seed}`)).toBe(true);
    expect(containsSeed(randomTestKeypair().publicKey)).toBe(false);
  });

  it('refuses to print a seed and prints everything else', () => {
    const lines: string[] = [];
    const log = guardedLogger([seed], (line) => lines.push(line));
    log('public only');
    expect(() => log(`oops ${seed}`)).toThrow(/refusing/);
    expect(() => log(randomTestKeypair().secret)).toThrow(/refusing/);
    expect(lines).toEqual(['public only']);
  });

  it('removes seeds from error text', () => {
    const text = safeErrorText(new Error(`bad ${seed}`), 'x');
    expect(text).toBe('bad [redacted-seed]');
    expect(safeErrorText('nope', 'fallback')).toBe('fallback');
  });
});
