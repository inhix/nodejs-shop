import { createHash, randomBytes } from 'node:crypto';

/** 256 random bits, base64url: 43 characters, like session tokens (ADR 0012). */
export function newCartToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Guest carts are found by this hash; the token itself is never stored. */
export function hashCartToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The guest token from the `X-Cart-Token` header, or undefined when absent or malformed. A
 * malformed token is treated like none (the caller just has no cart), never as an error.
 */
export function cartTokenFrom(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? undefined : header;
  return value !== undefined && TOKEN_PATTERN.test(value) ? value : undefined;
}
