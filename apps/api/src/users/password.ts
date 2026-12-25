import { randomBytes } from 'node:crypto';

import { hash, parseOptions, verify } from '@node-rs/argon2';
import type { Options } from '@node-rs/argon2';

/**
 * ADR 0012: Argon2id, m = 19 MiB, t = 2, p = 1 (the OWASP minimum). Argon2id is the package's
 * default algorithm; its `Algorithm` const enum cannot be read under `isolatedModules`, so
 * the algorithm is checked by the hash's PHC prefix instead (`needsRehash`).
 */
export const PASSWORD_HASH_OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const satisfies Options;

/**
 * NIST SP 800-63B: normalize before hashing, so the same password typed on different
 * keyboards (composed vs. decomposed characters) gives the same hash.
 */
const UNICODE_FORM = 'NFKC';

export function normalize(input: string): string {
  return input.normalize(UNICODE_FORM);
}

export async function hashPassword(password: string): Promise<string> {
  return hash(normalize(password), PASSWORD_HASH_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  return verify(passwordHash, normalize(password));
}

/** True when the hash was made with other parameters; it is replaced at the next login. */
export function needsRehash(passwordHash: string): boolean {
  if (!passwordHash.startsWith('$argon2id$')) return true;
  const used = parseOptions(passwordHash);
  return (
    used.memoryCost !== PASSWORD_HASH_OPTIONS.memoryCost ||
    used.timeCost !== PASSWORD_HASH_OPTIONS.timeCost ||
    used.parallelism !== PASSWORD_HASH_OPTIONS.parallelism
  );
}

/** The hash of random bytes nobody has seen: no password matches it. */
export async function unusablePasswordHash(): Promise<string> {
  return hashPassword(randomBytes(32).toString('base64url'));
}

let dummyHash: Promise<string> | undefined;

/**
 * Spends the same time as a real check when the email is unknown, so response times do not
 * reveal which emails have accounts (ADR 0012). The hash is made once, on first use, from
 * random bytes, so no input can match it. If making it fails, the next call tries again:
 * a cached failure would answer unknown emails with 500 and known ones with 401 (#95).
 */
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= unusablePasswordHash().catch((error: unknown) => {
    dummyHash = undefined;
    throw error;
  });
  await verifyPassword(await dummyHash, password);
}
