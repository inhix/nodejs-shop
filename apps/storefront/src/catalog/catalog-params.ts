import {
  COLOR_FAMILIES,
  DENSITY_RANGES,
  FIBRE_GROUPS,
  MAX_KOPIYKAS,
  PATTERNS,
  queryInteger,
  storeProductListQuerySchema,
  WIDTH_RANGES,
} from '@shop/contracts';
import type {
  ColorFamily,
  DensityRange,
  FibreGroup,
  Locale,
  Pattern,
  StoreProductSort,
  WidthRange,
} from '@shop/contracts';
import type { paths } from '@shop/api-client';
import { z } from 'zod';

import { CATALOG_PAGE_SIZE } from './page-size';

/** What the catalog's URL query selects. Prices are whole hryvnias, as the customer typed them. */
export interface CatalogFilters {
  q?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock: boolean;
  /** The detail filters (ADR 0033): ticked values, in the filter's order; `[]` when none. */
  fibre: FibreGroup[];
  color: ColorFamily[];
  pattern: Pattern[];
  width: WidthRange[];
  density: DensityRange[];
  sort?: StoreProductSort;
  cursor?: string;
}

/** The filter groups that take several values, each with its options in display order. */
export const OPTION_GROUPS = {
  fibre: FIBRE_GROUPS,
  color: COLOR_FAMILIES,
  pattern: PATTERNS,
  width: WIDTH_RANGES,
  density: DENSITY_RANGES,
} as const;

export type OptionGroup = keyof typeof OPTION_GROUPS;

export const OPTION_GROUP_NAMES = Object.keys(OPTION_GROUPS) as OptionGroup[];

/** No detail filter ticked. */
export const NO_OPTIONS: Pick<CatalogFilters, OptionGroup> = {
  fibre: [],
  color: [],
  pattern: [],
  width: [],
  density: [],
};

export type PriceField = 'minPrice' | 'maxPrice';

export interface ParsedCatalogParams {
  filters: CatalogFilters;
  /** Price fields whose value was dropped as invalid; the form says so next to them. */
  invalid: PriceField[];
}

export type StoreProductsQuery = NonNullable<
  paths['/store/products']['get']['parameters']['query']
>;

export type StoreFacetsQuery = NonNullable<paths['/store/facets']['get']['parameters']['query']>;

/** A catalog URL's query: a ticked detail filter repeats its key (`?color=blue&color=white`). */
export type CatalogQuery = Record<string, string | string[]>;

const KOPIYKAS_PER_HRYVNIA = 100;

/** Products per page; in its own module so the client grid imports only the number. */
export { CATALOG_PAGE_SIZE };
const query = storeProductListQuerySchema.shape;
/** Whole hryvnias whose kopiykas still fit the contract's price bound. */
const hryvniasSchema = queryInteger(
  z
    .int()
    .min(0)
    .max(Math.floor(MAX_KOPIYKAS / KOPIYKAS_PER_HRYVNIA)),
);

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * A detail filter's ticked values: known ones only, each once, in the filter's order, so the
 * same choice always makes the same URL. An unknown value is dropped, like a bad price.
 */
function ticked<T extends string>(params: SearchParams, key: string, options: readonly T[]): T[] {
  const raw = params[key];
  const values = new Set(raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]);
  return options.filter((option) => values.has(option));
}

/** A URL's search params as the page's `searchParams` has them: repeated keys as arrays. */
export function searchParamsRecord(params: URLSearchParams): SearchParams {
  const record: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    record[key] = values.length === 1 ? (values[0] ?? '') : values;
  }
  return record;
}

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
    fibre: ticked(params, 'fibre', FIBRE_GROUPS),
    color: ticked(params, 'color', COLOR_FAMILIES),
    pattern: ticked(params, 'pattern', PATTERNS),
    width: ticked(params, 'width', WIDTH_RANGES),
    density: ticked(params, 'density', DENSITY_RANGES),
    ...(q !== undefined && { q }),
    ...(minPrice !== undefined && { minPrice }),
    ...(maxPrice !== undefined && { maxPrice }),
    ...(sort !== undefined && (sort !== 'relevance' || q !== undefined) && { sort }),
  };
  const cursor = parsed(query.cursor, single(params, 'cursor'));
  if (cursor !== undefined) filters.cursor = cursor;
  return { filters, invalid };
}

/** The detail filters that have ticks, as the API and the URL take them. */
function tickedOptions(filters: CatalogFilters): Partial<Pick<CatalogFilters, OptionGroup>> {
  return Object.fromEntries(
    OPTION_GROUP_NAMES.filter((group) => filters[group].length > 0).map((group) => [
      group,
      filters[group],
    ]),
  );
}

/** Which part of the shop a page lists: all of it, a category, or what is on sale (#752). */
export interface CatalogScope {
  readonly category?: string | undefined;
  readonly onSale?: boolean;
}

/** The `GET /store/facets` query (ADR 0033): the list's filters, without paging or sorting. */
export function toFacetsQuery(
  filters: CatalogFilters,
  locale: Locale,
  { category, onSale = false }: CatalogScope = {},
): StoreFacetsQuery {
  const { q, minPrice, maxPrice, inStock } = filters;
  return {
    locale,
    ...(category !== undefined && { category }),
    ...(onSale && { onSale: 'true' }),
    ...(q !== undefined && { q }),
    ...(minPrice !== undefined && { minPrice: minPrice * KOPIYKAS_PER_HRYVNIA }),
    ...(maxPrice !== undefined && { maxPrice: maxPrice * KOPIYKAS_PER_HRYVNIA }),
    ...(inStock && { inStock: 'true' }),
    ...tickedOptions(filters),
  };
}

/** The `GET /store/products` query: hryvnias become kopiykas only here. */
export function toProductsQuery(
  filters: CatalogFilters,
  locale: Locale,
  scope: CatalogScope = {},
): StoreProductsQuery {
  const { sort, cursor } = filters;
  return {
    ...toFacetsQuery(filters, locale, scope),
    limit: CATALOG_PAGE_SIZE,
    ...(sort !== undefined && { sort }),
    ...(cursor !== undefined && { cursor }),
  };
}

/** The catalog URL's query for `filters`, e.g. for the next page's link. Keeps the hryvnias. */
export function toSearchParams(filters: CatalogFilters): CatalogQuery {
  const { q, minPrice, maxPrice, inStock, sort, cursor } = filters;
  return {
    ...(q !== undefined && { q }),
    ...(minPrice !== undefined && { minPrice: String(minPrice) }),
    ...(maxPrice !== undefined && { maxPrice: String(maxPrice) }),
    ...(inStock && { inStock: 'true' }),
    ...tickedOptions(filters),
    ...(sort !== undefined && { sort }),
    ...(cursor !== undefined && { cursor }),
  };
}

/** The first page's query: the same filters without the cursor. */
export function firstPageParams(filters: CatalogFilters): CatalogQuery {
  return toSearchParams({ ...filters, cursor: undefined });
}

/** Whether anything narrows the list, so "clear filters" has something to clear. */
export function hasFilters(filters: CatalogFilters): boolean {
  const { q, minPrice, maxPrice, inStock } = filters;
  return (
    q !== undefined ||
    minPrice !== undefined ||
    maxPrice !== undefined ||
    inStock ||
    OPTION_GROUP_NAMES.some((group) => filters[group].length > 0)
  );
}

/**
 * A catalog page as search engines should index it (#338, decision 4): no search, filter, sort
 * or later page. Any of those is a variant of the plain page, which is its canonical address.
 */
export function isPlainCatalog(filters: CatalogFilters): boolean {
  return !hasFilters(filters) && filters.sort === undefined && filters.cursor === undefined;
}

/** One removable chip above the results (#355, decision 6), with the query that removes it. */
export type FilterChip =
  | { kind: 'q'; q: string; remove: CatalogQuery }
  | { kind: 'price'; min?: number; max?: number; remove: CatalogQuery }
  | { kind: 'inStock'; remove: CatalogQuery }
  | { kind: 'option'; group: OptionGroup; value: string; remove: CatalogQuery };

/** A sort by relevance needs a search: without the search it goes too. */
function sortWithout(filters: CatalogFilters, q: string | undefined): CatalogFilters['sort'] {
  return q === undefined && filters.sort === 'relevance' ? undefined : filters.sort;
}

/**
 * The chips for what narrows the list: the search, the price range and "in stock". Removing
 * one keeps the others and starts from the first page.
 */
export function filterChips(filters: CatalogFilters): FilterChip[] {
  const base: CatalogFilters = { ...filters, cursor: undefined };
  const chips: FilterChip[] = [];
  if (filters.q !== undefined) {
    chips.push({
      kind: 'q',
      q: filters.q,
      remove: toSearchParams({ ...base, q: undefined, sort: sortWithout(filters, undefined) }),
    });
  }
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    chips.push({
      kind: 'price',
      ...(filters.minPrice !== undefined && { min: filters.minPrice }),
      ...(filters.maxPrice !== undefined && { max: filters.maxPrice }),
      remove: toSearchParams({ ...base, minPrice: undefined, maxPrice: undefined }),
    });
  }
  // A chip for each ticked value, in the panel's order (E1: "Бавовна ×", "Синій ×").
  for (const group of OPTION_GROUP_NAMES) {
    for (const value of filters[group]) {
      const others = (filters[group] as readonly string[]).filter((item) => item !== value);
      chips.push({
        kind: 'option',
        group,
        value,
        remove: toSearchParams({ ...base, [group]: others }),
      });
    }
  }
  if (filters.inStock) {
    chips.push({ kind: 'inStock', remove: toSearchParams({ ...base, inStock: false }) });
  }
  return chips;
}

/** "Скинути все": every filter and the search go; a sort that still works stays. */
export function clearAllParams(filters: CatalogFilters): CatalogQuery {
  return toSearchParams({ ...NO_OPTIONS, inStock: false, sort: sortWithout(filters, undefined) });
}

/** The sheet's reset: its own filters (price, stock) go; the search and the sort stay. */
export function clearSheetParams(filters: CatalogFilters): CatalogQuery {
  return toSearchParams({
    ...filters,
    ...NO_OPTIONS,
    minPrice: undefined,
    maxPrice: undefined,
    inStock: false,
    cursor: undefined,
  });
}

/**
 * How many of the sheet's filters are set, for "Фільтри · N" (E1: "Фільтри · 4" for Бавовна,
 * Синій, a price range and stock): each ticked value counts, the price range once.
 */
export function sheetFilterCount(filters: CatalogFilters): number {
  const price = filters.minPrice !== undefined || filters.maxPrice !== undefined ? 1 : 0;
  const options = OPTION_GROUP_NAMES.reduce((total, group) => total + filters[group].length, 0);
  return price + options + (filters.inStock ? 1 : 0);
}

/** The query for the same list in another order (#357): the filters stay, from the first page. */
export function sortParams(filters: CatalogFilters, sort: StoreProductSort): CatalogQuery {
  return toSearchParams({ ...filters, sort, cursor: undefined });
}
