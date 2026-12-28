import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import sitemap from './sitemap';

const ORIGIN = 'https://shop.example.com';

/** The product pages by cursor (`''` is the first), and whether the categories answer. */
let pages: Record<string, { slugs: string[]; next: string | null } | 'fails'>;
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
const product = (slug: string) => ({
  id,
  slug,
  name: slug,
  categoryId: id,
  measure: 'length',
  priceFrom: price,
  sale: null,
  image: null,
  inStock: true,
  composition: [],
  widthCm: null,
  swatches: [],
  languages: ['uk', 'en'],
});

vi.mock('../kept-api-client', () => ({
  getKeptApiClient: () => ({
    GET: (path: string, init: { params: { query: { cursor?: string } } }) => {
      const failed = { error: {}, response: new Response(null, { status: 503 }) };
      const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
      if (path === '/store/categories') {
        return Promise.resolve(categoriesFail ? failed : ok({ items: [category] }));
      }
      const page = pages[init.params.query.cursor ?? ''];
      if (page === undefined || page === 'fails') return Promise.resolve(failed);
      const items = page.slugs.map(product);
      return Promise.resolve(ok({ items, nextCursor: page.next, total: 3 }));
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
  pages = { '': { slugs: ['a', 'b'], next: '2' }, '2': { slugs: ['c'], next: null } };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('/sitemap.xml', () => {
  it('lists every page of products (#339)', async () => {
    expect(await paths()).toEqual(['/catalog/lon', '/product/a', '/product/b', '/product/c']);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('lists what loaded when a later page of products fails, and logs it (#432, Q13)', async () => {
    pages['2'] = 'fails';
    expect(await paths()).toEqual(['/catalog/lon', '/product/a', '/product/b']);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it('lists the products when the categories fail', async () => {
    categoriesFail = true;
    expect(await paths()).toEqual(['/product/a', '/product/b', '/product/c']);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it('fails when no product loaded: crawlers keep the sitemap they have', async () => {
    pages[''] = 'fails';
    await expect(sitemap()).rejects.toThrow('sitemap');
  });
});
