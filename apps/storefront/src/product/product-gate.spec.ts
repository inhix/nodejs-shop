import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { productGate as ProductGate } from './product-gate';

/** What the API answers, or no answer. */
let api: number | 'down';
/** The product's address now; the one asked for unless a test moves it. */
let movedTo: string | undefined;
let asked: Request[];
let productGate: typeof ProductGate;

const visitor = new Headers({ 'x-forwarded-for': '198.51.100.7' });

beforeEach(async () => {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
  vi.stubGlobal('fetch', (request: Request) => {
    asked.push(request);
    if (api === 'down') return Promise.reject(new TypeError('fetch failed'));
    const slug = movedTo ?? new URL(request.url).pathname.split('/').at(-1);
    return Promise.resolve(
      Response.json({ slug }, { status: api, headers: { 'retry-after': '17' } }),
    );
  });
  api = 200;
  movedTo = undefined;
  asked = [];
  // The known products live in the module.
  vi.resetModules();
  ({ productGate } = await import('./product-gate'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('productGate (#586)', () => {
  it('asks once about a product, as the visitor, in any language', async () => {
    for (const path of [
      '/product/lon',
      '/en/product/lon',
      '/product/lon/',
      '/product/%6Con',
      '/%70roduct/lon',
      '/%65n/product/lon',
    ]) {
      expect(await productGate(path, visitor)).toEqual({ open: true });
    }
    expect(asked.map((request) => new URL(request.url).pathname)).toEqual(['/store/products/lon']);
    expect(asked[0]?.headers.get('x-forwarded-for')).toBe('198.51.100.7');
  });

  it('asks again about a known product once staff changed the catalog (#643)', async () => {
    await productGate('/product/lon', visitor);
    (await import('../catalog-changes')).countCatalogChange();
    movedTo = 'lon-novyi';
    expect(await productGate('/product/lon', visitor)).toEqual({
      open: false,
      movedTo: '/product/lon-novyi',
    });
  });

  it('sends an address without a product to the 404, and asks again next time', async () => {
    api = 404;
    const closed = { open: false };
    expect(await productGate('/en/product/nema', visitor)).toEqual(closed);
    expect(await productGate('/en/product/nema', visitor)).toEqual(closed);
    expect(asked).toHaveLength(2);
    // Created since.
    api = 200;
    expect(await productGate('/en/product/nema', visitor)).toEqual({ open: true });
  });

  it('refuses a visitor past their limit, but not a product already known', async () => {
    await productGate('/product/lon', visitor);
    api = 429;
    expect(await productGate('/product/shovk', visitor)).toEqual({ open: false, retryAfter: '17' });
    expect(await productGate('/product/lon', visitor)).toEqual({ open: true });
  });

  it('sends a former address to the current one, in the same language (#626)', async () => {
    movedTo = 'lon-novyi';
    for (const [from, to] of [
      ['/product/lon', '/product/lon-novyi'],
      ['/en/product/lon/', '/en/product/lon-novyi'],
      ['/%65n/product/lon', '/en/product/lon-novyi'],
    ] as const) {
      expect(await productGate(from, visitor)).toEqual({ open: false, movedTo: to });
    }
    expect(await productGate('/product/lon-novyi', visitor)).toEqual({ open: true });
  });

  it('notices within five minutes that a known product has moved (#626)', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    await productGate('/product/lon', visitor);
    movedTo = 'lon-novyi';
    vi.setSystemTime(299_999);
    expect(await productGate('/product/lon', visitor)).toEqual({ open: true });
    vi.setSystemTime(300_000);
    expect(await productGate('/product/lon', visitor)).toEqual({
      open: false,
      movedTo: '/product/lon-novyi',
    });
  });

  it('shows a product known for longer to a visitor past their limit', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    await productGate('/product/lon', visitor);
    vi.setSystemTime(300_000);
    api = 429;
    expect(await productGate('/product/lon', visitor)).toEqual({ open: true });
  });

  it.each(['down', 500, 503] as const)('lets the page decide when the API is %s', async (state) => {
    api = state;
    expect(await productGate('/product/lon', visitor)).toEqual({ open: true });
  });

  it('asks nothing for other pages and for addresses no product can have', async () => {
    for (const path of [
      '/',
      '/catalog/lon',
      '/product',
      '/product/-',
      '/product/Lon',
      '/product/%',
      '/product/a/b',
    ]) {
      expect(await productGate(path, visitor)).toEqual({ open: true });
    }
    expect(asked).toHaveLength(0);
  });
});
