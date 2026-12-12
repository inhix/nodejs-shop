import { createHash, randomBytes } from 'node:crypto';

import { secretTokenSchema } from '@shop/contracts';

/**
 * Bearer-style secrets that open one thing: a guest cart (#159), a guest order (#165). Only
 * their SHA-256 is stored, so a database leak opens nothing. Session tokens (ADR 0012) follow
 * the same scheme in the users module.
 */

/** 256 random bits, base64url: 43 characters. */
export function newSecretToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What is stored and looked up; the token itself never is. */
export function hashSecretToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * The token from a request header, or undefined when absent, repeated or malformed. A
 * malformed token is treated like none, never as an error.
 */
export function secretTokenFrom(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? undefined : header;
  // The contract's own format (#182 H12): what OpenAPI documents is what is checked here.
  return secretTokenSchema.safeParse(value).success ? value : undefined;
}
