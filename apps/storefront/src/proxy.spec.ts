import {
  getRedirectUrl,
  getRewrittenUrl,
  unstable_doesMiddlewareMatch,
} from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { config, proxy } from './proxy';

function request(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://shop.test${path}`, { headers });
}

describe('proxy (locale routing)', () => {
  it('serves Ukrainian without a prefix', async () => {
    expect(getRewrittenUrl(await proxy(request('/')))).toBe('http://shop.test/uk');
    expect(getRewrittenUrl(await proxy(request('/catalog')))).toBe('http://shop.test/uk/catalog');
  });

  it('serves English under /en, as requested', async () => {
    const response = await proxy(request('/en/catalog'));
    expect(getRedirectUrl(response)).toBeNull();
    expect(getRewrittenUrl(response)).toBeNull();
  });

  it('redirects the explicit /uk prefix to the unprefixed URL', async () => {
    expect(getRedirectUrl(await proxy(request('/uk/catalog')))).toBe('http://shop.test/catalog');
  });

  // ADR 0025: the URL alone decides the language, so caches and crawlers see one page per URL.
  it('ignores Accept-Language and sets no locale cookie', async () => {
    const response = await proxy(request('/', { 'accept-language': 'en-GB,en;q=0.9' }));
    expect(getRedirectUrl(response)).toBeNull();
    expect(getRewrittenUrl(response)).toBe('http://shop.test/uk');
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('runs for pages, but not for health checks, Next files or files with an extension', () => {
    const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });
    expect(matches('/')).toBe(true);
    expect(matches('/en/catalog')).toBe(true);
    expect(matches('/healthy-snacks')).toBe(true);
    expect(matches('/health/live')).toBe(false);
    expect(matches('/_next/static/chunk.js')).toBe(false);
    expect(matches('/favicon.ico')).toBe(false);
  });
});

describe('proxy (session cookie)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('refreshes a due session cookie, on a locale redirect too', async () => {
    vi.stubEnv('API_URL', 'http://api.test');
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const user = {
      id: '01937a5e-0000-7000-8000-000000000001',
      email: 'john.doe@example.com',
      firstName: 'John',
      lastName: 'Doe',
      role: 'staff',
      locale: 'uk',
      emailVerified: true,
    };
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ ...user, session: { expiresAt, absoluteExpiresAt: null } })),
    );

    const response = await proxy(
      request('/uk/catalog', { cookie: `__Host-session=${'a'.repeat(43)}` }),
    );

    expect(getRedirectUrl(response)).toBe('http://shop.test/catalog');
    expect(response.cookies.get('__Host-session')?.maxAge).toBeGreaterThan(7190);
    expect(response.cookies.get('__Host-session-check')).toBeDefined();
  });
});
