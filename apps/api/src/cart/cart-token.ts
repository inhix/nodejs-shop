import { hashSecretToken, newSecretToken, secretTokenFrom } from '../platform/secret-token.js';

/** A guest cart's token: 256 random bits (platform/secret-token.ts). */
export function newCartToken(): string {
  return newSecretToken();
}

/** Guest carts are found by this hash; the token itself is never stored. */
export function hashCartToken(token: string): string {
  return hashSecretToken(token);
}

/**
 * The guest token from the `X-Cart-Token` header, or undefined when absent or malformed. A
 * malformed token is treated like none (the caller just has no cart), never as an error.
 */
export function cartTokenFrom(header: string | string[] | undefined): string | undefined {
  return secretTokenFrom(header);
}
