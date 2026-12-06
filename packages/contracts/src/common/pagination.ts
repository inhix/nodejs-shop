import { z } from 'zod';

import { queryInteger } from './query.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/**
 * Query parameters of every list endpoint; endpoints `.extend()` it with their filters.
 * `cursor` is opaque: clients pass back the previous page's `nextCursor` unchanged.
 */
export const paginationQuerySchema = z.strictObject({
  limit: queryInteger(z.int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE)),
  cursor: z
    .string()
    .max(512)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface Paginated<T> {
  items: T[];
  /** `null` on the last page. There is no total count (keyset pagination). */
  nextCursor: string | null;
}

/** The response schema of a list endpoint whose items match `item`. */
export function paginatedSchema<T extends z.ZodType>(
  item: T,
): z.ZodObject<{ items: z.ZodArray<T>; nextCursor: z.ZodNullable<z.ZodString> }> {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable() });
}
