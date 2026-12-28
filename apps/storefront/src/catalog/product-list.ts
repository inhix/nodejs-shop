import 'server-only';
import { localeSchema, slugSchema } from '@shop/contracts';

import { parseCatalogParams, searchParamsRecord, toProductsQuery } from './catalog-params';
import { getProducts } from './load-catalog';

/**
 * The next page for the catalog's "Показати ще" (#359, ADR 0028 Amendments): the catalog's own
 * query (category, search, prices in hryvnias, stock, sort, cursor), read like the page reads
 * it, then asked of the API with the visitor's IP, as the page does. The browser may keep an
 * answer for a minute: prices and stock move, but a customer pressing the button twice need not
 * wait twice.
 */
const CACHE_CONTROL = 'private, max-age=60';

/** `GET /api/products?locale=…&category=…&cursor=…&…`: `{ items, nextCursor }`. */
export async function listProducts(request: Request): Promise<Response> {
  // Repeated keys stay lists, as on the page: the detail filters (`color=blue&color=white`).
  const params = searchParamsRecord(new URL(request.url).searchParams);
  const locale = localeSchema.safeParse(params.locale ?? 'uk');
  const category =
    params.category === undefined ? undefined : slugSchema.safeParse(params.category);
  const { filters, invalid } = parseCatalogParams(params);
  // The page drops a bad value and shows the rest; a request for "more" with one would answer a
  // different list than the one on the screen, so it is refused.
  if (
    !locale.success ||
    category?.success === false ||
    invalid.length > 0 ||
    filters.cursor === undefined
  ) {
    return problem(400, 'validation_error');
  }
  const loaded = await getProducts(
    toProductsQuery(filters, locale.data, {
      category: category?.data,
      onSale: params.onSale === 'true',
    }),
  );
  if (!loaded.ok) {
    // No answer is 503; an answer that broke the contract arrives as a 2xx and is the API's
    // fault, so 502, never a 2xx with an error.
    const status = loaded.error.status ?? 503;
    return problem(status >= 400 ? status : 502, loaded.error.code);
  }
  return Response.json(loaded.data, { headers: { 'cache-control': CACHE_CONTROL } });
}

/** Codes only, never the API's text: the page translates them. Never cached. */
function problem(status: number, code: string): Response {
  return Response.json({ code }, { status, headers: { 'cache-control': 'no-store' } });
}
