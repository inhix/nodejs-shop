import { createCipheriv, randomBytes } from 'node:crypto';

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
    const [version, keyId, iv, tag, data] = sealer.seal(token, 'checkout-a').split('.');
    const flipped = Buffer.from(data ?? '', 'base64url');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    const tampered = [version, keyId, iv, tag, flipped.toString('base64url')].join('.');
    expect(sealer.open(tampered, 'checkout-a')).toBeUndefined();
  });

  it('names its key, so a rotated key still opens what it sealed (#198 L3)', () => {
    const old = new TokenSealer(Buffer.alloc(32, 1));
    const sealedBefore = old.seal(token, 'checkout-a');
    const rotated = new TokenSealer(Buffer.alloc(32, 9), [Buffer.alloc(32, 1)]);

    expect(rotated.open(sealedBefore, 'checkout-a')).toBe(token);
    expect(rotated.usesCurrentKey(sealedBefore)).toBe(false);
    expect(rotated.usesCurrentKey(rotated.seal(token, 'checkout-a'))).toBe(true);
    // New values use the new key: once the previous key is dropped, old ones no longer open.
    expect(rotated.seal(token, 'checkout-b').split('.')[1]).not.toBe(sealedBefore.split('.')[1]);
    expect(new TokenSealer(Buffer.alloc(32, 9)).open(sealedBefore, 'checkout-a')).toBeUndefined();
  });

  it('still opens a value sealed before keys were named (`v1`, #193)', () => {
    const key = Buffer.alloc(32, 1);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from('checkout-a'));
    const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    const legacy = ['v1', iv, cipher.getAuthTag(), data]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.');

    expect(new TokenSealer(Buffer.alloc(32, 2), [key]).open(legacy, 'checkout-a')).toBe(token);
  });

  it.each([
    '',
    'v1',
    'v2.a.b.c',
    'v2.a.b.c.d.e.f',
    'v1.a.b.c.d',
    'v3.a.b.c.d',
    'not-sealed-at-all',
  ])('returns undefined for a malformed value: %j', (value) => {
    expect(sealer.open(value, 'checkout-a')).toBeUndefined();
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => new TokenSealer(Buffer.alloc(16))).toThrow('32 bytes');
  });
});
