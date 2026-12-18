import {
  getRedirectUrl,
  getRewrittenUrl,
  unstable_doesMiddlewareMatch,
} from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';

import { config, proxy } from './proxy';

function request(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://shop.test${path}`, { headers });
}

describe('proxy (locale routing)', () => {
  it('serves Ukrainian without a prefix', () => {
    expect(getRewrittenUrl(proxy(request('/')))).toBe('http://shop.test/uk');
    expect(getRewrittenUrl(proxy(request('/catalog')))).toBe('http://shop.test/uk/catalog');
  });

  it('serves English under /en, as requested', () => {
    const response = proxy(request('/en/catalog'));
    expect(getRedirectUrl(response)).toBeNull();
    expect(getRewrittenUrl(response)).toBeNull();
  });

  it('redirects the explicit /uk prefix to the unprefixed URL', () => {
    expect(getRedirectUrl(proxy(request('/uk/catalog')))).toBe('http://shop.test/catalog');
  });

  // ADR 0025: the URL alone decides the language, so caches and crawlers see one page per URL.
  it('ignores Accept-Language and sets no locale cookie', () => {
    const response = proxy(request('/', { 'accept-language': 'en-GB,en;q=0.9' }));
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
