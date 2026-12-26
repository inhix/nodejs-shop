import type { z } from 'zod';

import { findUnstorable, ValidationProblemException } from './validation.js';

/**
 * Pagination cursors are opaque to clients: base64url-encoded JSON of the last row's sort
 * keys. They are not signed; a tampered cursor only selects a different page, and it is
 * validated like any other input before it reaches a query.
 */
export function encodeCursor(keys: unknown): string {
  return Buffer.from(JSON.stringify(keys), 'utf8').toString('base64url');
}

/** Decodes a `cursor` query parameter, or answers 400 `validation_error` at `/cursor`. */
export function decodeCursor<T extends z.ZodType>(cursor: string, schema: T): z.output<T> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    decoded = undefined;
  }
  const result = schema.safeParse(decoded);
  // The query's own check cannot see such text inside the encoded keys.
  if (!result.success || findUnstorable(decoded) !== undefined) {
    throw new ValidationProblemException([
      { in: 'query', pointer: '/cursor', code: 'invalid_cursor', detail: 'Invalid cursor' },
    ]);
  }
  return result.data;
}
