import { trimTrailingZeros } from './stellar-tx';

describe('trimTrailingZeros', () => {
  it('keeps whole tens', () => {
    expect(trimTrailingZeros('10.0000000')).toBe('10');
  });

  it('keeps significant fraction digits', () => {
    expect(trimTrailingZeros('10.1000000')).toBe('10.1');
  });
});
