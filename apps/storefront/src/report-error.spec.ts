import type { ErrorReport } from '@shop/error-reports';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getApiClient } from './api-client';
import { proxy } from './proxy';
import { getKeptApiClient } from './kept-api-client';

const reports = vi.hoisted((): ErrorReport[] => []);
vi.mock('@shop/error-reports', async (original) => ({
  ...(await original<object>()),
  createErrorReporter: () => ({ report: (report: ErrorReport) => void reports.push(report) }),
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

// What Next.js never tells `onRequestError` (#686 C1).
describe('errors reported by our own code', () => {
  beforeEach(() => {
    reports.length = 0;
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubEnv('STOREFRONT_URL', 'https://shop.example');
    vi.stubEnv('ASSETS_BASE_URL', 'https://media.example/shop-media');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('the proxy: reported, and Next.js still answers it', async () => {
    const error = new Error('x');
    const request = new NextRequest('http://site.test/login?email=olena@example.com');
    vi.spyOn(request, 'nextUrl', 'get').mockImplementation(() => {
      throw error;
    });
    await expect(proxy(request)).rejects.toBe(error);
    expect(reports).toEqual([{ error, text: 'The proxy failed', tags: { kind: 'proxy' } }]);
  });

  it.each([
    ['refused', new TypeError('fetch failed')],
    ['too late', new DOMException('x', 'TimeoutError')],
  ])('an API that gives no answer: %s', async (_name, error) => {
    vi.stubGlobal('fetch', () => Promise.reject(error));
    await expect((await getApiClient()).GET('/me')).rejects.toBe(error);
    const report = { error, text: 'The API did not answer', tags: { kind: 'api-call' } };
    expect(reports).toEqual([report]);
    await expect(getKeptApiClient().GET('/store/categories')).rejects.toBe(error);
    expect(reports).toEqual([report, report]);
  });

  it('neither an answer that says no nor a visitor who left', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}', { status: 503 })));
    await (await getApiClient()).GET('/me');
    vi.stubGlobal('fetch', () => Promise.reject(new DOMException('x', 'AbortError')));
    await expect((await getApiClient()).GET('/me')).rejects.toThrow();
    expect(reports).toEqual([]);
  });
});
