import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import sitemap from './sitemap';

const ORIGIN = 'https://shop.example.com';

/** Whether the products and the categories answer. */
let productsFail: boolean;
let categoriesFail: boolean;

const id = '01a29061-dd48-7839-9714-50a724984ecb';
const price = { amount: 24_550, currency: 'UAH' };
const category = {
  id,
  parentId: null,
  slug: 'lon',
  name: 'Льон',
  sortOrder: 0,
  productCount: 3,
  measure: 'length',
  priceFrom: price,
  sale: null,
  imageUrl: null,
  imageCopies: [],
  languages: ['uk', 'en'],
};
const product = (slug: string) => ({ slug, languages: ['uk', 'en'] });

vi.mock('../kept-api-client', () => ({
  getKeptApiClient: () => ({
    GET: (path: string) => {
      const answer = (fails: boolean, items: unknown[]) =>
        Promise.resolve(
          fails
            ? { error: {}, response: new Response(null, { status: 503 }) }
            : { data: { items }, response: new Response(null, { status: 200 }) },
        );
      return path === '/store/categories'
        ? answer(categoriesFail, [category])
        : answer(productsFail, ['a', 'b', 'c'].map(product));
    },
  }),
}));

async function paths(): Promise<string[]> {
  const urls = (await sitemap()).map((entry) => entry.url.slice(ORIGIN.length));
  return urls.filter((url) => /^\/(catalog|product)\//.test(url));
}

beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('STOREFRONT_URL', ORIGIN);
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
  vi.stubEnv('STOREFRONT_INDEXABLE', 'true');
  for (const name of ['NAME', 'TAX_ID', 'ADDRESS', 'PHONE', 'HOURS']) {
    vi.stubEnv(`SELLER_${name}`, 'x');
  }
  vi.stubEnv('SELLER_EMAIL', 'shop@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  categoriesFail = false;
  productsFail = false;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('/sitemap.xml', () => {
  it('lists every category and product (#339)', async () => {
    expect(await paths()).toEqual(['/catalog/lon', '/product/a', '/product/b', '/product/c']);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('lists the products when the categories fail', async () => {
    categoriesFail = true;
    expect(await paths()).toEqual(['/product/a', '/product/b', '/product/c']);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it('fails when the products did not load: crawlers keep the sitemap they have', async () => {
    productsFail = true;
    await expect(sitemap()).rejects.toThrow('sitemap');
  });
});
