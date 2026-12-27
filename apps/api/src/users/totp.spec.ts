import { describe, expect, it } from 'vitest';

import { base32, matchingStep, totpCode, totpStep, totpUri } from './totp.js';

/** RFC 6238, appendix B: the SHA-1 secret. */
const SECRET = Buffer.from('12345678901234567890');

describe('TOTP (RFC 6238)', () => {
  // The RFC lists 8 digits; ours are the last 6 of them (the same number modulo 10^6).
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('gives the published code at %i seconds', (seconds, published) => {
    expect(totpCode(SECRET, totpStep(new Date(seconds * 1000)))).toBe(published.slice(2));
  });

  // RFC 4648, section 10, without the padding.
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ])('writes %j in base32', (text, expected) => {
    expect(base32(Buffer.from(text))).toBe(expected);
  });

  const now = new Date(1234567890 * 1000);
  const step = totpStep(now);

  it('accepts the code of the step before, now and after, and no further', () => {
    expect(
      [-2, -1, 0, 1, 2].map((d) => matchingStep(SECRET, totpCode(SECRET, step + d), now, null)),
    ).toEqual([undefined, step - 1, step, step + 1, undefined]);
  });

  it('refuses a code of the last used step or an earlier one', () => {
    expect(matchingStep(SECRET, totpCode(SECRET, step), now, step)).toBeUndefined();
    expect(matchingStep(SECRET, totpCode(SECRET, step - 1), now, step)).toBeUndefined();
    expect(matchingStep(SECRET, totpCode(SECRET, step + 1), now, step)).toBe(step + 1);
  });

  it.each(['', '12345', '1234567', '12345a', '１２３４５６'])('refuses %j', (code) => {
    expect(matchingStep(SECRET, code, now, null)).toBeUndefined();
  });

  it('builds the Key URI apps read from the QR code', () => {
    const uri = totpUri(SECRET, 'My shop', 'a+b@example.com');
    expect(uri).toMatch(/^otpauth:\/\/totp\/My%20shop:a%2Bb%40example\.com\?/);
    expect(Object.fromEntries(new URL(uri).searchParams)).toEqual({
      // Not written out: secret scanners take the RFC's public test key for a real one.
      secret: base32(SECRET),
      issuer: 'My shop',
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
    expect(totpUri(SECRET, 'Льон:шовк', 'a')).toContain(
      `totp/${encodeURIComponent('Льон шовк')}:a?`,
    );
  });
});
