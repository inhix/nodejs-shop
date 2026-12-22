import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { proxy } from './proxy';

// A file of its own: the config is parsed once per file, and this one is indexable (#338).
beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  vi.stubEnv('STOREFRONT_INDEXABLE', 'true');
});

describe('proxy, indexable shop', () => {
  it('lets search engines index the pages', async () => {
    const response = await proxy(new NextRequest('http://shop.test/catalog'));
    expect(response.headers.get('x-robots-tag')).toBeNull();
  });
});
