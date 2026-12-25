import type { ApiError } from '@shop/next-session/api-error';
import { UNKNOWN_ERROR_CODE } from '@shop/next-session/api-error';

/**
 * Why "Купити знову" could not add a line (#430 P14, #433 R8): the item is off sale; there is
 * not that much in stock; its old length no longer fits the fabric's minimum or step; the
 * cart cannot hold that much; or the shop did not answer properly, which says nothing about the item.
 */
export type SkipReason = 'gone' | 'stock' | 'length' | 'limit' | 'busy';

/** The cart address's parameter for each reason, with how many lines it stopped. */
const PARAMETERS = {
  gone: 'skipped',
  stock: 'stock',
  length: 'length',
  limit: 'limit',
  busy: 'busy',
} as const;
const REASONS: readonly SkipReason[] = ['gone', 'stock', 'length', 'limit', 'busy'];

const REASON_OF: Readonly<Partial<Record<string, SkipReason>>> = {
  insufficient_stock: 'stock',
  invalid_quantity: 'length',
  cart_limit: 'limit',
};

export interface SkippedLines {
  readonly reason: SkipReason;
  readonly count: number;
}

export function skipReason({ status, code }: Pick<ApiError, 'status' | 'code'>): SkipReason {
  if (status === null || status >= 500 || status === 429 || code === UNKNOWN_ERROR_CODE) {
    return 'busy';
  }
  return REASON_OF[code] ?? 'gone';
}

/** The refusal to show when nothing was added: first the one the customer can do most about. */
export function nothingAddedCode(errors: readonly ApiError[]): string {
  const of = (reason: SkipReason) => errors.find((error) => skipReason(error) === reason)?.code;
  return of('busy') ?? of('limit') ?? of('length') ?? of('stock') ?? 'nothing_added';
}

export function skippedQuery(errors: readonly ApiError[]): Record<string, string> {
  return Object.fromEntries(
    REASONS.map((reason): [string, number] => [
      PARAMETERS[reason],
      errors.filter((error) => skipReason(error) === reason).length,
    ])
      .filter(([, count]) => count > 0)
      .map(([name, count]) => [name, String(count)]),
  );
}

/** Reads `skippedQuery` back from the cart's address, which anyone can edit. */
export function parseSkipped(
  query: Readonly<Record<string, string | string[] | undefined>>,
): SkippedLines[] {
  return REASONS.map((reason) => ({ reason, count: Number(query[PARAMETERS[reason]]) })).filter(
    ({ count }) => Number.isInteger(count) && count > 0,
  );
}
