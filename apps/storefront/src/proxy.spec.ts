import {
  getRedirectUrl,
  getRewrittenUrl,
  unstable_doesMiddlewareMatch,
} from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { countCatalogChange } from './catalog-changes';
import { contentSecurityPolicy } from './security/content-security-policy';
import { config, proxy } from './proxy';

// The config is parsed once per process (and file), so every test shares these values.
beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
});

function request(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://shop.test${path}`, { headers });
}

describe('proxy (search engines, #338)', () => {
  it('keeps every page out of search results while the shop is not indexable', async () => {
    expect((await proxy(request('/catalog'))).headers.get('x-robots-tag')).toBe(
      'noindex, nofollow',
    );
  });

  it('sends no Link headers: the alternates are in the pages, from STOREFRONT_URL', async () => {
    expect((await proxy(request('/catalog'))).headers.get('link')).toBeNull();
  });
});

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
    // The checkout's search route handlers (#326) answer without locale handling.
    expect(matches('/api/delivery/cities')).toBe(false);
    expect(matches('/_next/static/chunk.js')).toBe(false);
    expect(matches('/favicon.ico')).toBe(false);
  });
});

describe('proxy (a language that is turned off, #729)', () => {
  const turnOn = (languages: string[]) => {
    countCatalogChange();
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ languages })));
  };
  afterEach(async () => {
    // The last answer is kept, and the tests below open English pages.
    turnOn(['uk', 'en']);
    await proxy(request('/en'));
    vi.unstubAllGlobals();
  });

  it('leads to the same page in Ukrainian for now, with its query', async () => {
    turnOn(['uk']);
    const response = await proxy(request('/en/catalog/lon?color=blue'));
    expect(response.status).toBe(307);
    expect(getRedirectUrl(response)).toBe('http://shop.test/catalog/lon?color=blue');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(getRedirectUrl(await proxy(request('/catalog/lon')))).toBeNull();
  });
});

describe('proxy (product pages, #586)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const api = (status: number) => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({}, { status, headers: { 'retry-after': '17' } })),
    );
  };

  it('renders a product, and the 404 page for an address without one', async () => {
    api(404);
    expect(getRewrittenUrl(await proxy(request('/product/nema')))).toBe(
      'http://shop.test/uk/product/-',
    );
    expect(getRewrittenUrl(await proxy(request('/en/product/nema')))).toBe(
      'http://shop.test/en/product/-',
    );
    api(200);
    expect(getRewrittenUrl(await proxy(request('/product/lon')))).toBe(
      'http://shop.test/uk/product/lon',
    );
  });

  it('sends a former address to the current one, unstored and with its query (#626)', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ slug: 'novyi' })));
    const response = await proxy(request('/en/product/staryi?variant=1&utm_source=x'));
    expect(response.status).toBe(308);
    expect(getRedirectUrl(response)).toBe(
      'http://shop.test/en/product/novyi?variant=1&utm_source=x',
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it("answers 429 in the page's language to a visitor past their limit", async () => {
    api(429);
    const response = await proxy(request('/en/product/shovk'));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('17');
    expect(await response.text()).toBe(
      'Too many requests. Please wait a moment and reload the page.',
    );
    expect(await (await proxy(request('/product/shovk'))).text()).toMatch(/Забагато запитів/);
  });
});

describe('proxy (the query for layouts, #626)', () => {
  it('passes the query on, never one the visitor made up', async () => {
    const passed = async (path: string) =>
      (await proxy(request(path, { 'x-page-query': '?made=up' }))).headers.get(
        'x-middleware-request-x-page-query',
      );
    expect(await passed('/catalog/lon?color=blue')).toBe('?color=blue');
    expect(await passed('/en/catalog/lon')).toBe('');
  });
});

describe('proxy (session cookie)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('refreshes a due session cookie, on a locale redirect too', async () => {
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const user = {
      id: '01937a5e-0000-7000-8000-000000000001',
      email: 'john.doe@example.com',
      firstName: 'John',
      lastName: 'Doe',
      role: 'staff',
      locale: 'uk',
      emailVerified: true,
      paternalName: null,
      phone: null,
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

// ADR 0027: pages may load images from the media origin, which is only known at run time.
describe('proxy (Content-Security-Policy)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends the baseline policy plus the media origin and payment form origin', async () => {
    const policy = (await proxy(request('/catalog'))).headers.get('content-security-policy');
    expect(policy).toBe(
      contentSecurityPolicy({
        development: false,
        imageOrigins: ['https://media.example.com'],
        // #328: LiqPay's checkout, the default of PAYMENT_FORM_ORIGINS.
        formActionOrigins: ['https://www.liqpay.ua'],
      }),
    );
    expect(policy).toContain("form-action 'self' https://www.liqpay.ua;");
    expect(policy).toContain("img-src 'self' blob: data: https://media.example.com;");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain('shop-media');
  });

  it('sends it on locale redirects and English pages too', async () => {
    for (const path of ['/uk/catalog', '/en/product/chair']) {
      const policy = (await proxy(request(path))).headers.get('content-security-policy');
      expect(policy).toContain('https://media.example.com');
    }
  });
});
