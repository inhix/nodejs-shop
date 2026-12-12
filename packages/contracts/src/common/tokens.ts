import { z } from 'zod';

/**
 * An opaque secret the API hands out: a guest cart's or guest order's token, a session token.
 * 256 random bits, base64url: exactly 43 characters. A header that does not look like one is
 * treated as absent, never as an error (#182 H12).
 */
export const secretTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** The header's format: 8–128 letters, digits, `-` and `_` (#182 H12, #181 G13). */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/** An `Idempotency-Key` value; a request without a valid one is refused with 400. */
export const idempotencyKeySchema = z.string().regex(IDEMPOTENCY_KEY_PATTERN);
