import { MAX_KOPIYKAS, queryInteger, storeProductListQuerySchema } from '@shop/contracts';
import type { Locale, StoreProductSort } from '@shop/contracts';
import type { paths } from '@shop/api-client';
import { z } from 'zod';

/** What the catalog's URL query selects. Prices are whole hryvnias, as the customer typed them. */
export interface CatalogFilters {
  q?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock: boolean;
  sort?: StoreProductSort;
  cursor?: string;
}

export type PriceField = 'minPrice' | 'maxPrice';

export interface ParsedCatalogParams {
  filters: CatalogFilters;
  /** Price fields whose value was dropped as invalid; the form says so next to them. */
  invalid: PriceField[];
}

export type StoreProductsQuery = NonNullable<
  paths['/store/products']['get']['parameters']['query']
>;

const KOPIYKAS_PER_HRYVNIA = 100;
const query = storeProductListQuerySchema.shape;
/** Whole hryvnias whose kopiykas still fit the contract's price bound. */
const hryvniasSchema = queryInteger(
  z
    .int()
    .min(0)
    .max(Math.floor(MAX_KOPIYKAS / KOPIYKAS_PER_HRYVNIA)),
);

type SearchParams = Record<string, string | string[] | undefined>;

/** One value per key: a repeated key is ambiguous, and an empty field means "not set". */
function single(params: SearchParams, key: string): string | undefined {
  const value = params[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function parsed<T>(schema: z.ZodType<T>, value: string | undefined): T | undefined {
  if (value === undefined) return undefined;
  const result = schema.safeParse(value);
  return result.success ? result.data : undefined;
}

/**
 * Reads a page's `searchParams` with the contract's own field schemas, one field at a time:
 * an invalid value is dropped rather than failing the page, and an invalid price is reported
 * for the form. `relevance` without `q` is dropped (the API would refuse it), and an inverted
 * price range is swapped, as the contract asks of the storefront.
 */
export function parseCatalogParams(params: SearchParams): ParsedCatalogParams {
  const invalid: PriceField[] = [];
  const price = (field: PriceField): number | undefined => {
    const raw = single(params, field);
    const value = parsed(hryvniasSchema, raw);
    if (raw !== undefined && value === undefined) invalid.push(field);
    return value;
  };
  const q = parsed(query.q, single(params, 'q'));
  let minPrice = price('minPrice');
  let maxPrice = price('maxPrice');
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    [minPrice, maxPrice] = [maxPrice, minPrice];
  }
  const sort = parsed(query.sort, single(params, 'sort'));
  const filters: CatalogFilters = {
    inStock: parsed(query.inStock, single(params, 'inStock')) === true,
    ...(q !== undefined && { q }),
    ...(minPrice !== undefined && { minPrice }),
    ...(maxPrice !== undefined && { maxPrice }),
    ...(sort !== undefined && (sort !== 'relevance' || q !== undefined) && { sort }),
  };
  const cursor = parsed(query.cursor, single(params, 'cursor'));
  if (cursor !== undefined) filters.cursor = cursor;
  return { filters, invalid };
}

/** The `GET /store/products` query: hryvnias become kopiykas only here. */
export function toProductsQuery(
  filters: CatalogFilters,
  locale: Locale,
  category?: string,
): StoreProductsQuery {
  const { q, minPrice, maxPrice, inStock, sort, cursor } = filters;
  return {
    locale,
    ...(category !== undefined && { category }),
    ...(q !== undefined && { q }),
    ...(minPrice !== undefined && { minPrice: minPrice * KOPIYKAS_PER_HRYVNIA }),
    ...(maxPrice !== undefined && { maxPrice: maxPrice * KOPIYKAS_PER_HRYVNIA }),
    ...(inStock && { inStock: 'true' }),
    ...(sort !== undefined && { sort }),
    ...(cursor !== undefined && { cursor }),
  };
}

/** The catalog URL's query for `filters`, e.g. for the next page's link. Keeps the hryvnias. */
export function toSearchParams(filters: CatalogFilters): Record<string, string> {
  const { q, minPrice, maxPrice, inStock, sort, cursor } = filters;
  return {
    ...(q !== undefined && { q }),
    ...(minPrice !== undefined && { minPrice: String(minPrice) }),
    ...(maxPrice !== undefined && { maxPrice: String(maxPrice) }),
    ...(inStock && { inStock: 'true' }),
    ...(sort !== undefined && { sort }),
    ...(cursor !== undefined && { cursor }),
  };
}

/** The next page's query, or `null` on the last page. The contract has no previous page. */
export function nextPageParams(
  filters: CatalogFilters,
  nextCursor: string | null,
): Record<string, string> | null {
  return nextCursor === null ? null : toSearchParams({ ...filters, cursor: nextCursor });
}

/** The first page's query: the same filters without the cursor. */
export function firstPageParams(filters: CatalogFilters): Record<string, string> {
  return toSearchParams({ ...filters, cursor: undefined });
}

/** Whether anything narrows the list, so "clear filters" has something to clear. */
export function hasFilters({ q, minPrice, maxPrice, inStock }: CatalogFilters): boolean {
  return q !== undefined || minPrice !== undefined || maxPrice !== undefined || inStock;
}

/**
 * A catalog page as search engines should index it (#338, decision 4): no search, filter, sort
 * or later page. Any of those is a variant of the plain page, which is its canonical address.
 */
export function isPlainCatalog(filters: CatalogFilters): boolean {
  return !hasFilters(filters) && filters.sort === undefined && filters.cursor === undefined;
}
