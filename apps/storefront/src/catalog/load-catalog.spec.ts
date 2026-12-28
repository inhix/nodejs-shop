import { storeCategoryListSchema } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { getCategories as GetCategories } from './load-catalog';

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ 'x-forwarded-for': '198.51.100.7' })),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

/** The slugs the API knows now, or no answer. */
let api: string[] | 'down';
let asked: Request[];
let getCategories: typeof GetCategories;

function answer(request: Request): Promise<Response> {
  asked.push(request);
  if (api === 'down') return Promise.reject(new TypeError('fetch failed'));
  const items = api.map((slug, index) => ({
    id: `01890a5d-ac96-774b-bcce-b302099a805${String(index)}`,
    parentId: null,
    slug,
    name: slug,
    sortOrder: index,
    productCount: 1,
    measure: 'length',
    priceFrom: { amount: 1000, currency: 'UAH' },
    imageUrl: null,
    imageCopies: [],
    languages: ['uk'],
  }));
  return Promise.resolve(Response.json(storeCategoryListSchema.parse({ items })));
}

async function slugs(categorySlug?: string): Promise<string[] | string> {
  const loaded = await getCategories('uk', categorySlug);
  return loaded.ok ? loaded.data.map((category) => category.slug) : loaded.error.code;
}

beforeEach(async () => {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
  vi.stubGlobal('fetch', answer);
  api = ['lon', 'shovk'];
  asked = [];
  // The kept answers live in a module.
  vi.resetModules();
  ({ getCategories } = await import('./load-catalog'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('getCategories (#553)', () => {
  it('asks the API once for many page views', async () => {
    for (const slug of [undefined, 'lon', 'shovk', 'lon']) {
      expect(await slugs(slug)).toEqual(['lon', 'shovk']);
    }
    expect(asked).toHaveLength(1);
  });

  it('finds a category created since, asking as the visitor', async () => {
    await slugs('lon');
    api = ['lon', 'shovk', 'nova'];
    expect(await slugs('nova')).toEqual(['lon', 'shovk', 'nova']);
    expect(asked).toHaveLength(2);
    expect(asked[1]?.headers.get('x-forwarded-for')).toBe('198.51.100.7');
  });

  it('gives a list without the category when there is none, so the page answers 404', async () => {
    expect(await slugs('no-such')).toEqual(['lon', 'shovk']);
  });

  it('while the API is down shows known categories and calls an unknown one an error', async () => {
    await slugs('lon');
    api = 'down';
    expect(await slugs('lon')).toEqual(['lon', 'shovk']);
    // Not "not found": it may exist.
    expect(await slugs('nova')).toBe('unavailable');
  });
});
