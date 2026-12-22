import { MAX_KOPIYKAS } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import {
  clearAllParams,
  clearSheetParams,
  filterChips,
  firstPageParams,
  hasFilters,
  isPlainCatalog,
  nextPageParams,
  parseCatalogParams,
  sheetFilterCount,
  sortParams,
  toProductsQuery,
  toSearchParams,
} from './catalog-params';

describe('parseCatalogParams', () => {
  it('reads every filter from the URL', () => {
    expect(
      parseCatalogParams({
        q: ' сукня ',
        minPrice: '100',
        maxPrice: '2500',
        inStock: 'true',
        sort: 'price_asc',
        cursor: 'abc_1-2',
      }),
    ).toEqual({
      filters: {
        q: 'сукня',
        minPrice: 100,
        maxPrice: 2500,
        inStock: true,
        sort: 'price_asc',
        cursor: 'abc_1-2',
      },
      invalid: [],
    });
  });

  it('treats empty fields, as a GET form sends them, as not set', () => {
    expect(parseCatalogParams({ q: '', minPrice: '', maxPrice: '  ', sort: '' })).toEqual({
      filters: { inStock: false },
      invalid: [],
    });
  });

  it.each(['12.50', '-5', '1e3', 'abc', '0x10', String(Math.floor(MAX_KOPIYKAS / 100) + 1)])(
    'drops and reports a price that is not whole hryvnias within bounds: %s',
    (value) => {
      expect(parseCatalogParams({ minPrice: value, maxPrice: '300' })).toEqual({
        filters: { inStock: false, maxPrice: 300 },
        invalid: ['minPrice'],
      });
    },
  );

  it('accepts the largest price whose kopiykas fit the contract', () => {
    const max = Math.floor(MAX_KOPIYKAS / 100);
    expect(parseCatalogParams({ maxPrice: String(max) }).filters.maxPrice).toBe(max);
  });

  it('swaps an inverted price range', () => {
    expect(parseCatalogParams({ minPrice: '900', maxPrice: '100' }).filters).toMatchObject({
      minPrice: 100,
      maxPrice: 900,
    });
  });

  it('drops values outside the contract without failing', () => {
    expect(
      parseCatalogParams({
        q: 'x'.repeat(101),
        inStock: 'yes',
        sort: 'cheapest',
        cursor: 'not a cursor!',
        unknown: 'kept out',
      }),
    ).toEqual({ filters: { inStock: false }, invalid: [] });
  });

  it('drops a repeated key', () => {
    expect(parseCatalogParams({ q: ['a', 'b'], minPrice: ['1', '2'] }).filters).toEqual({
      inStock: false,
    });
  });

  it('drops relevance without a search query, which the API refuses', () => {
    expect(parseCatalogParams({ sort: 'relevance' }).filters.sort).toBeUndefined();
    expect(parseCatalogParams({ sort: 'relevance', q: 'плаття' }).filters.sort).toBe('relevance');
  });
});

describe('toProductsQuery', () => {
  it('converts hryvnias to kopiykas and sends only what is set', () => {
    expect(
      toProductsQuery(
        { q: 'сукня', minPrice: 100, maxPrice: 2500, inStock: true, sort: 'newest', cursor: 'c1' },
        'en',
        'dresses',
      ),
    ).toEqual({
      locale: 'en',
      limit: 24,
      category: 'dresses',
      q: 'сукня',
      minPrice: 10_000,
      maxPrice: 250_000,
      inStock: 'true',
      sort: 'newest',
      cursor: 'c1',
    });
  });

  it('sends only the locale and the page size for an unfiltered catalog', () => {
    expect(toProductsQuery({ inStock: false }, 'uk')).toEqual({ locale: 'uk', limit: 24 });
  });

  it('keeps a zero price', () => {
    expect(toProductsQuery({ inStock: false, minPrice: 0 }, 'uk')).toEqual({
      locale: 'uk',
      limit: 24,
      minPrice: 0,
    });
  });
});

describe('page links', () => {
  const filters = { q: 'сукня', minPrice: 100, inStock: true, sort: 'price_desc' as const };

  it('builds the URL query with hryvnias, as the customer typed them', () => {
    expect(toSearchParams({ ...filters, cursor: 'c1' })).toEqual({
      q: 'сукня',
      minPrice: '100',
      inStock: 'true',
      sort: 'price_desc',
      cursor: 'c1',
    });
  });

  it('links the next page with the same filters and the new cursor', () => {
    expect(nextPageParams({ ...filters, cursor: 'c1' }, 'c2')).toEqual({
      q: 'сукня',
      minPrice: '100',
      inStock: 'true',
      sort: 'price_desc',
      cursor: 'c2',
    });
  });

  it('has no next page on the last page', () => {
    expect(nextPageParams(filters, null)).toBeNull();
  });

  it('links the first page without the cursor', () => {
    expect(firstPageParams({ ...filters, cursor: 'c1' })).toEqual({
      q: 'сукня',
      minPrice: '100',
      inStock: 'true',
      sort: 'price_desc',
    });
  });

  it('round-trips through the URL', () => {
    const withCursor = { ...filters, maxPrice: 900, cursor: 'c1' };
    expect(parseCatalogParams(toSearchParams(withCursor)).filters).toEqual(withCursor);
  });
});

describe('hasFilters', () => {
  it('counts what narrows the list, not the sort or the page', () => {
    expect(hasFilters({ inStock: false, sort: 'newest', cursor: 'c1' })).toBe(false);
    expect(hasFilters({ inStock: true })).toBe(true);
    expect(hasFilters({ inStock: false, maxPrice: 0 })).toBe(true);
  });
});

describe('isPlainCatalog (#338)', () => {
  it('is plain only without a search, filter, sort or later page', () => {
    expect(isPlainCatalog({ inStock: false })).toBe(true);
    expect(isPlainCatalog({ inStock: false, q: 'кеди' })).toBe(false);
    expect(isPlainCatalog({ inStock: true })).toBe(false);
    expect(isPlainCatalog({ inStock: false, minPrice: 100 })).toBe(false);
    expect(isPlainCatalog({ inStock: false, sort: 'newest' })).toBe(false);
    expect(isPlainCatalog({ inStock: false, cursor: 'abc' })).toBe(false);
  });
});

describe('filter chips (#355)', () => {
  const all = {
    q: 'льон',
    minPrice: 50,
    maxPrice: 200,
    inStock: true,
    sort: 'relevance',
    cursor: 'c2',
  } as const;

  it('has a chip per filter, each removing only itself and starting from the first page', () => {
    expect(filterChips(all)).toEqual([
      // Without the search, a sort by relevance goes too: the API refuses it.
      { kind: 'q', q: 'льон', remove: { minPrice: '50', maxPrice: '200', inStock: 'true' } },
      {
        kind: 'price',
        min: 50,
        max: 200,
        remove: { q: 'льон', inStock: 'true', sort: 'relevance' },
      },
      {
        kind: 'inStock',
        remove: { q: 'льон', minPrice: '50', maxPrice: '200', sort: 'relevance' },
      },
    ]);
  });

  it('has a price chip for one bound alone', () => {
    expect(filterChips({ inStock: false, maxPrice: 300 })).toEqual([
      { kind: 'price', max: 300, remove: {} },
    ]);
  });

  it('has no chips for a sort or a page alone', () => {
    expect(filterChips({ inStock: false, sort: 'price_asc', cursor: 'c2' })).toEqual([]);
  });

  it('clears everything but a sort that still works', () => {
    expect(clearAllParams(all)).toEqual({});
    expect(clearAllParams({ ...all, sort: 'price_desc' })).toEqual({ sort: 'price_desc' });
  });

  it("clears the sheet's filters and keeps the search and the sort", () => {
    expect(clearSheetParams(all)).toEqual({ q: 'льон', sort: 'relevance' });
  });

  it('counts the price range once and the stock filter once', () => {
    expect(sheetFilterCount(all)).toBe(2);
    expect(sheetFilterCount({ inStock: false, minPrice: 10 })).toBe(1);
    expect(sheetFilterCount({ inStock: false, q: 'льон' })).toBe(0);
  });
});

describe('sortParams (#357)', () => {
  it('keeps the search and filters, sets the sort and starts from the first page', () => {
    expect(
      sortParams(
        { q: 'льон', minPrice: 50, inStock: true, sort: 'newest', cursor: 'c3' },
        'price_asc',
      ),
    ).toEqual({ q: 'льон', minPrice: '50', inStock: 'true', sort: 'price_asc' });
  });
});
