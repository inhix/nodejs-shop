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

  it('asks Next.js to cache the answer, without the visitor’s IP or session', async () => {
    const calls: { request: Request; init: RequestInit | undefined }[] = [];
    vi.stubGlobal('fetch', (request: Request, init?: RequestInit) => {
      calls.push({ request, init });
      return Promise.resolve(Response.json({ status: 'ok' }));
    });

    await getPublicApiClient().GET('/health/ready');

    expect(calls).toHaveLength(1);
    expect(calls[0]?.request.url).toBe('http://api.test/health/ready');
    expect(calls[0]?.request.headers.has('x-forwarded-for')).toBe(false);
    expect(calls[0]?.request.headers.has('authorization')).toBe(false);
    expect(calls[0]?.init).toEqual({ next: { revalidate: PUBLIC_REVALIDATE_SECONDS } });
  });
});
