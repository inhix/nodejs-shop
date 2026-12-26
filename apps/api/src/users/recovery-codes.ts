import { createHash, randomBytes } from 'node:crypto';

import { RECOVERY_CODE_COUNT } from '@shop/contracts';

import { base32 } from './totp.js';

/** 28 letters of 5 random bits: too many to guess, so a plain SHA-256 is enough to store (ADR 0037). */
const CODE_LETTERS = 28;
const CODE_BYTES = Math.ceil((CODE_LETTERS * 5) / 8);

/**
 * New codes as shown to the person: seven groups of four, `ABCD-EFGH-…`. Those made before #605
 * have four groups and still work.
 */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () =>
    (base32(randomBytes(CODE_BYTES)).slice(0, CODE_LETTERS).match(/.{4}/g) ?? []).join('-'),
  );
}

/** A code as typed, without the spaces and dashes people add, in capitals. */
export function normalizeCode(typed: string): string {
  return typed.replaceAll(/[\s-]/g, '').toUpperCase();
}

export function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(normalizeCode(code)).digest('hex');
}
