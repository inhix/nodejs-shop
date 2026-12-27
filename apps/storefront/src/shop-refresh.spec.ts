import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { refreshShop as RefreshShop } from './shop-refresh';

const SECRET = 'a-secret-made-up-for-this-test-only';
const revalidateTag = vi.fn();
vi.mock('next/cache', () => ({ revalidateTag }));

let refreshShop: typeof RefreshShop;
let changes: () => number;

beforeEach(async () => {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
  vi.stubEnv('STOREFRONT_REFRESH_SECRET', SECRET);
  revalidateTag.mockClear();
  // The config is parsed once per module.
  vi.resetModules();
  ({ refreshShop } = await import('./shop-refresh'));
  changes = (await import('./catalog-changes')).catalogChanges;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function message(body: unknown, authorization: string | null = `Bearer ${SECRET}`): Request {
  return new Request('https://shop.example.com/api/refresh', {
    method: 'POST',
    headers: authorization === null ? {} : { authorization },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('refreshShop (#643)', () => {
  it('forgets the pages of the named products, and every list', async () => {
    const before = changes();
    const response = await refreshShop(message({ products: ['lon', 'lon-staryi'] }));
    expect(response.status).toBe(204);
    expect(revalidateTag.mock.calls).toEqual([
      ['product:lon', { expire: 0 }],
      ['product:lon-staryi', { expire: 0 }],
    ]);
    expect(changes()).toBe(before + 1);
  });

  it('forgets everything after a category changed', async () => {
    expect((await refreshShop(message({ everything: true }))).status).toBe(204);
    expect(revalidateTag.mock.calls).toEqual([['catalog', { expire: 0 }]]);
  });

  it.each([null, '', SECRET, 'Bearer', 'Bearer wrong', `Bearer ${SECRET}x`, `Basic ${SECRET}`])(
    'refuses anyone without the secret (%j)',
    async (authorization) => {
      const before = changes();
      expect((await refreshShop(message({ everything: true }, authorization))).status).toBe(401);
      expect(revalidateTag).not.toHaveBeenCalled();
      expect(changes()).toBe(before);
    },
  );

  it.each(['', '{', {}, { products: [] }, { products: ['Not A Slug'] }, { everything: false }])(
    'refuses a message it does not understand (%j)',
    async (body) => {
      expect((await refreshShop(message(body))).status).toBe(400);
      expect(revalidateTag).not.toHaveBeenCalled();
    },
  );

  it('is not there without a secret', async () => {
    vi.stubEnv('STOREFRONT_REFRESH_SECRET', undefined);
    vi.resetModules();
    ({ refreshShop } = await import('./shop-refresh'));
    expect((await refreshShop(message({ everything: true }, 'Bearer undefined'))).status).toBe(404);
    expect(revalidateTag).not.toHaveBeenCalled();
  });
});
