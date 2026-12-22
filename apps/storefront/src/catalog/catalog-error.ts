import type { ApiError } from '@shop/next-session/api-error';
import { UNAVAILABLE_CODE } from '@shop/next-session/api-error';

/** The keys under `Catalog.errors` in the messages. */
export type CatalogErrorKey = 'unavailable' | 'rateLimited' | 'invalidCursor' | 'generic';

/**
 * Which message a failed catalog call shows. A stale or edited page link fails at `/cursor`
 * (`invalid_cursor`), and the page offers the first page instead. Every other code gets the
 * generic message: the page sends nothing else a customer could correct.
 */
export function catalogErrorKey(error: ApiError): CatalogErrorKey {
  if (error.code === UNAVAILABLE_CODE) return 'unavailable';
  if (error.code === 'rate_limited') return 'rateLimited';
  if (error.fieldErrors?.some((field) => field.path === 'cursor')) return 'invalidCursor';
  return 'generic';
}
