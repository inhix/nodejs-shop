import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StoreProductsQuery } from './catalog-params';
import { listProducts } from './product-list';

type Loaded = { ok: true; data: unknown } | { ok: false; error: { status?: number; code: string } };

const state = vi.hoisted((): { queries: StoreProductsQuery[]; loaded: Loaded } => ({
  queries: [],
  loaded: { ok: true, data: { items: [], nextCursor: null } },
}));

vi.mock('./load-catalog', () => ({
  getProducts: (query: StoreProductsQuery) => {
    state.queries.push(query);
    return Promise.resolve(state.loaded);
  },
}));

const request = (query: string) => new Request(`http://127.0.0.1:3001/api/products?${query}`);
const page = { items: [], nextCursor: 'c3' };

afterEach(() => {
  state.queries = [];
  state.loaded = { ok: true, data: { items: [], nextCursor: null } };
});

describe('GET /api/products', () => {
  it('asks the API for the next page of the same listing, as the page reads the URL', async () => {
    state.loaded = { ok: true, data: page };

    const response = await listProducts(
      request(
        'locale=en&category=lon&q=%D0%BB%D1%8C%D0%BE%D0%BD&minPrice=50&inStock=true&sort=price_asc&cursor=c2',
      ),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(page);
    expect(response.headers.get('cache-control')).toBe('private, max-age=60');
    expect(state.queries).toEqual([
      {
        locale: 'en',
        limit: 24,
        category: 'lon',
        q: 'льон',
        minPrice: 5000,
        inStock: 'true',
        sort: 'price_asc',
        cursor: 'c2',
      },
    ]);
  });

  it('asks in Ukrainian without a locale and for every category without one', async () => {
    await listProducts(request('cursor=c2'));

    expect(state.queries).toEqual([{ locale: 'uk', limit: 24, cursor: 'c2' }]);
  });

  it.each([
    ['without a cursor', 'locale=uk'],
    ['with an empty cursor', 'cursor='],
    ['with an unknown locale', 'locale=de&cursor=c2'],
    ['with a category that is not a slug', 'category=%20Lon%20&cursor=c2'],
    ['with a price that is not whole hryvnias', 'minPrice=12.5&cursor=c2'],
  ])('refuses a request %s and asks nothing', async (_, query) => {
    const response = await listProducts(request(query));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: 'validation_error' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(state.queries).toEqual([]);
  });

  it('passes on an API error with its code, never cached', async () => {
    state.loaded = { ok: false, error: { status: 400, code: 'invalid_cursor' } };

    const response = await listProducts(request('cursor=stale'));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: 'invalid_cursor' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 503 without an answer from the API and 502 for a broken one', async () => {
    state.loaded = { ok: false, error: { code: 'network_error' } };
    expect((await listProducts(request('cursor=c2'))).status).toBe(503);

    state.loaded = { ok: false, error: { status: 200, code: 'unexpected_response' } };
    expect((await listProducts(request('cursor=c2'))).status).toBe(502);
  });
});
