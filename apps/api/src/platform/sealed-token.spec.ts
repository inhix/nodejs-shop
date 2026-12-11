import { describe, expect, it } from 'vitest';

import { TokenSealer } from './sealed-token.js';
import { newSecretToken } from './secret-token.js';

describe('TokenSealer (#182 H3)', () => {
  const sealer = new TokenSealer(Buffer.alloc(32, 1));
  const token = newSecretToken();

  it('opens what it sealed, for the same context', () => {
    expect(sealer.open(sealer.seal(token, 'checkout-a'), 'checkout-a')).toBe(token);
  });

  it('never seals the same token to the same value twice, and never shows the token', () => {
    const one = sealer.seal(token, 'checkout-a');
    const two = sealer.seal(token, 'checkout-a');
    expect(one).not.toBe(two);
    expect(one).not.toContain(token);
  });

  it('does not open for another context: a value copied to another order stays shut', () => {
    expect(sealer.open(sealer.seal(token, 'checkout-a'), 'checkout-b')).toBeUndefined();
  });

  it('does not open with another key', () => {
    const other = new TokenSealer(Buffer.alloc(32, 2));
    expect(other.open(sealer.seal(token, 'checkout-a'), 'checkout-a')).toBeUndefined();
  });

  it('does not open a tampered value', () => {
    const [version, iv, tag, data] = sealer.seal(token, 'checkout-a').split('.');
    const flipped = Buffer.from(data ?? '', 'base64url');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    const tampered = [version, iv, tag, flipped.toString('base64url')].join('.');
    expect(sealer.open(tampered, 'checkout-a')).toBeUndefined();
  });

  it.each(['', 'v1', 'v2.a.b.c', 'v1.a.b.c.d', 'not-sealed-at-all'])(
    'returns undefined for a malformed value: %j',
    (value) => {
      expect(sealer.open(value, 'checkout-a')).toBeUndefined();
    },
  );

  it('refuses a key that is not 32 bytes', () => {
    expect(() => new TokenSealer(Buffer.alloc(16))).toThrow('32 bytes');
  });
});
