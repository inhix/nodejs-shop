import type { ApiClient } from '@shop/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const MINUTE = 60_000;

/** What the API does now: a price it answers, a status it fails with, or no answer. */
let api: { price: number } | { status: number } | 'down';
let asked: Request[];
let client: ApiClient;

function answer(request: Request): Promise<Response> {
  asked.push(request);
  if (api === 'down') return Promise.reject(new TypeError('fetch failed'));
  if ('status' in api) return Promise.resolve(Response.json({}, { status: api.status }));
  return Promise.resolve(Response.json({ price: api.price }));
}

async function price(locale: 'uk' | 'en' = 'uk'): Promise<unknown> {
  const { data, response } = await client.GET('/store/categories', {
    params: { query: { locale } },
  });
  return data === undefined ? response.status : (data as unknown as { price: number }).price;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
  vi.stubGlobal('fetch', answer);
  api = { price: 500 };
  asked = [];
  // The answers are kept in the module.
  vi.resetModules();
  client = (await import('./kept-api-client')).getKeptApiClient();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('getKeptApiClient', () => {
  it('asks once in five minutes for each address, with no IP address or session', async () => {
    expect(await price()).toBe(500);
    api = { price: 900 };
    vi.advanceTimersByTime(5 * MINUTE - 1);
    expect(await price()).toBe(500);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.headers.has('x-forwarded-for')).toBe(false);
    expect(asked[0]?.headers.has('authorization')).toBe(false);

    expect(await price('en')).toBe(900);
    expect(asked).toHaveLength(2);
  });

  it('keeps its answer while pages Next.js keeps ask for the same address (#579)', async () => {
    await price();
    const other = (await import('./public-api-client')).getPublicApiClient();
    await other.GET('/store/categories', { params: { query: { locale: 'uk' } } });
    expect(asked).toHaveLength(2);
    api = { price: 900 };
    expect(await price()).toBe(500);
    expect(asked).toHaveLength(2);
  });

  it('never shows the first visitor after a quiet night the old answer (#432, Q3)', async () => {
    await price();
    api = { price: 900 };
    vi.advanceTimersByTime(8 * 60 * MINUTE);
    expect(await price()).toBe(900);
  });

  it('asks again once staff changed the catalog, in both languages (#643)', async () => {
    await price();
    await price('en');
    api = { price: 900 };
    (await import('./catalog-changes')).countCatalogChange();
    expect([await price(), await price('en')]).toEqual([900, 900]);
    expect(await price()).toBe(900);
    expect(asked).toHaveLength(4);
  });

  it('does not take an answer asked for before the change for the new one (#643)', async () => {
    const before = price();
    (await import('./catalog-changes')).countCatalogChange();
    api = { price: 900 };
    expect(await price()).toBe(900);
    await before;
    expect(await price()).toBe(900);
  });

  it('asks the API once for visitors who arrive together', async () => {
    expect(await Promise.all([price(), price(), price()])).toEqual([500, 500, 500]);
    expect(asked).toHaveLength(1);
  });

  it.each(['down', { status: 503 }, { status: 429 }] as const)(
    'goes on with the last answer when the API fails (%j), and tries again after 30 seconds',
    async (failure) => {
      await price();
      vi.advanceTimersByTime(5 * MINUTE);
      api = failure;
      expect(await price()).toBe(500);
      expect(await price()).toBe(500);
      expect(asked).toHaveLength(2);

      api = { price: 900 };
      vi.advanceTimersByTime(30_000);
      expect(await price()).toBe(900);
    },
  );

  it('passes a failure on when it has no answer yet, and keeps no failure', async () => {
    api = { status: 503 };
    expect(await price()).toBe(503);
    api = 'down';
    await expect(price()).rejects.toThrow('fetch failed');
    api = { price: 900 };
    expect(await price()).toBe(900);
  });
});
