import { describe, expect, it } from 'vitest';

import { hashRecoveryCode, newRecoveryCodes } from './recovery-codes.js';

describe('recovery codes', () => {
  it('makes ten different codes, grouped for reading', () => {
    const codes = newRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){6}$/);
  });

  it('hashes a code the same however it is typed', () => {
    const expected = hashRecoveryCode('ABCD-EFGH-IJKL-MNOP');
    expect(hashRecoveryCode(' abcd efgh ijkl mnop ')).toBe(expected);
    expect(hashRecoveryCode('ABCDEFGHIJKLMNOQ')).not.toBe(expected);
  });
});
