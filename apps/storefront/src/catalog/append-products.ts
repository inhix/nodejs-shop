import type { ProductSummary } from '@shop/contracts';

/**
 * The list with its next page. A product that sold out in between moves to the end of the list
 * (#779) and comes a second time: it stays where the customer saw it first.
 */
export function appendProducts(
  shown: readonly ProductSummary[],
  page: readonly ProductSummary[],
): ProductSummary[] {
  const ids = new Set(shown.map(({ id }) => id));
  return [...shown, ...page.filter(({ id }) => !ids.has(id))];
}
