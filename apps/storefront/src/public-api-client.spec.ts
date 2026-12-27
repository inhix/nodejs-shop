import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getPublicApiClient, PUBLIC_REVALIDATE_SECONDS } from './public-api-client';

// Reading the request would make every page using this client render per request.
vi.mock('next/headers', () => ({
  headers: () => {
    throw new Error('getPublicApiClient must not read request headers');
  },
  cookies: () => {
    throw new Error('getPublicApiClient must not read cookies');
  },
}));

describe('getPublicApiClient', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
    vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  let calls: { request: Request; init: RequestInit | undefined }[] = [];

  function apiAnswers(answer: () => Response) {
    calls = [];
    vi.stubGlobal('fetch', async (request: Request, init?: RequestInit) => {
      calls.push({ request, init });
      await Promise.resolve();
      return answer();
    });
  }
  const ok = (status: string) => () => Response.json({ status });
  const status = async () => (await getPublicApiClient().GET('/health/ready')).data;

  it('asks Next.js to cache the answer, without the visitor’s IP or session', async () => {
    apiAnswers(ok('ok'));

    await getPublicApiClient().GET('/health/ready');

    expect(calls).toHaveLength(1);
    expect(calls[0]?.request.url).toBe('http://api.test/health/ready');
    expect(calls[0]?.request.headers.has('x-forwarded-for')).toBe(false);
    expect(calls[0]?.request.headers.has('authorization')).toBe(false);
    expect(calls[0]?.init).toEqual({
      next: { revalidate: PUBLIC_REVALIDATE_SECONDS, tags: ['catalog'] },
    });
  });

  it('marks a product’s own answer with its address, so it can be dropped alone (#643)', async () => {
    apiAnswers(ok('ok'));
    const query = { locale: 'en' } as const;
    await getPublicApiClient().GET('/store/products/{slug}', {
      params: { path: { slug: 'lon-bilyi' }, query },
    });
    await getPublicApiClient().GET('/store/products', { params: { query } });

    const tags = calls.map(({ init }) => (init as { next: { tags: string[] } }).next.tags);
    expect(tags).toEqual([['catalog', 'product:lon-bilyi'], ['catalog']]);
  });

  it.each([
    [
      'cannot be reached',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['fails', () => Response.json({}, { status: 503 })],
    ['refuses this server for now', () => Response.json({}, { status: 429 })],
  ])('uses the last answer, however old, when the API %s (#432, Q3)', async (_name, failure) => {
    apiAnswers(ok('old'));
    await status();
    apiAnswers(failure);
    expect(await status()).toEqual({ status: 'old' });
    apiAnswers(ok('new'));
    expect(await status()).toEqual({ status: 'new' });
  });

  it('takes "not found" for an answer: a product taken off sale does not come back', async () => {
    apiAnswers(ok('old'));
    await status();
    apiAnswers(() => Response.json({}, { status: 404 }));
    const { response } = await getPublicApiClient().GET('/health/ready');
    expect(response.status).toBe(404);
    // Not in a later outage either.
    apiAnswers(() => Response.json({}, { status: 503 }));
    expect(await status()).toBeUndefined();
  });

  it('passes a failure on when there is no earlier answer', async () => {
    apiAnswers(() => Response.json({}, { status: 503 }));
    const page = () =>
      getPublicApiClient().GET('/store/categories', { params: { query: { locale: 'en' } } });
    expect((await page()).response.status).toBe(503);
    apiAnswers(() => {
      throw new TypeError('fetch failed');
    });
    await expect(page()).rejects.toThrow('fetch failed');
  });
});
