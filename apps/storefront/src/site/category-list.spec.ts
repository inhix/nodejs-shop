import type { StoreCategory } from '@shop/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listCategories } from './category-list';

type Loaded =
  { ok: true; data: StoreCategory[] } | { ok: false; error: { status?: number; code: string } };

const state = vi.hoisted((): { locales: string[]; loaded: Loaded } => ({
  locales: [],
  loaded: { ok: true, data: [] },
}));

vi.mock('../seo/public-catalog', () => ({
  getPublicCategories: (locale: string) => {
    state.locales.push(locale);
    return Promise.resolve(state.loaded);
  },
}));

const category: StoreCategory = {
  id: '01a29061-dd48-7839-9714-50a724984ecb',
  parentId: null,
  slug: 'lon',
  name: 'Льон',
  sortOrder: 0,
  productCount: 3,
  measure: 'length',
  priceFrom: { amount: 24_550, currency: 'UAH' },
  imageUrl: null,
  imageCopies: [],
  languages: ['uk'],
};
const request = (query: string) => new Request(`http://127.0.0.1:3001/api/categories${query}`);

afterEach(() => {
  state.locales = [];
  state.loaded = { ok: true, data: [] };
});

describe('GET /api/categories', () => {
  it('answers the categories in the API shape and lets any cache keep them for 5 minutes', async () => {
    state.loaded = { ok: true, data: [category] };

    const response = await listCategories(request('?locale=en'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [category] });
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    expect(state.locales).toEqual(['en']);
  });

  it('asks in Ukrainian when no locale is given', async () => {
    await listCategories(request(''));

    expect(state.locales).toEqual(['uk']);
  });

  it.each(['?locale=de', '?locale=uk&extra=1'])(
    'refuses %s with 400 and asks nothing',
    async (query) => {
      const response = await listCategories(request(query));

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ code: 'validation_error' });
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(state.locales).toEqual([]);
    },
  );

  it('passes on an API error status with its code, never cached', async () => {
    state.loaded = { ok: false, error: { status: 429, code: 'rate_limited' } };

    const response = await listCategories(request('?locale=uk'));

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ code: 'rate_limited' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 503 when the API did not answer', async () => {
    state.loaded = { ok: false, error: { code: 'network_error' } };

    expect((await listCategories(request('?locale=uk'))).status).toBe(503);
  });

  it('answers 502, not a 2xx, when the API broke the contract', async () => {
    state.loaded = { ok: false, error: { status: 200, code: 'unexpected_response' } };

    expect((await listCategories(request('?locale=uk'))).status).toBe(502);
  });
});
