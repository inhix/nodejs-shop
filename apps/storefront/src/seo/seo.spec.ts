import type { Category } from '@shop/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { robotsRules } from './robots-rules';
import { sitemapEntries } from './sitemap-entries';
import { publicPageMetadata } from './site-metadata';
import { localizedPath, pageAlternates } from './site-urls';
import { breadcrumbList, categoryTrail } from './structured-data';

const ORIGIN = 'https://shop.example.com';

describe('localizedPath and pageAlternates', () => {
  it('leaves Ukrainian unprefixed and puts English under /en', () => {
    expect(localizedPath('/', 'uk')).toBe('/');
    expect(localizedPath('/', 'en')).toBe('/en');
    expect(localizedPath('/catalog/vzuttia', 'en')).toBe('/en/catalog/vzuttia');
  });

  it("gives each language's address, Ukrainian as x-default, and the page's own as canonical", () => {
    expect(pageAlternates(ORIGIN, '/product/kedy', 'en', ['uk', 'en'])).toEqual({
      canonical: `${ORIGIN}/en/product/kedy`,
      languages: {
        uk: `${ORIGIN}/product/kedy`,
        en: `${ORIGIN}/en/product/kedy`,
        'x-default': `${ORIGIN}/product/kedy`,
      },
    });
    expect(pageAlternates(ORIGIN, '/', 'uk', ['uk'])).toEqual({
      canonical: `${ORIGIN}/`,
      languages: { uk: `${ORIGIN}/`, 'x-default': `${ORIGIN}/` },
    });
  });
});

describe('publicPageMetadata', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('keeps a public page open to search engines, and only a filtered one out (TQ3 of #432)', async () => {
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubEnv('STOREFRONT_URL', ORIGIN);
    vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');

    // Only the languages that are on (#729).
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ languages: ['uk'] })));

    expect(await publicPageMetadata('/product/kedy', 'uk')).toEqual({
      alternates: pageAlternates(ORIGIN, '/product/kedy', 'uk', ['uk']),
    });
    expect((await publicPageMetadata('/catalog', 'uk', { indexable: false })).robots).toEqual({
      index: false,
      follow: true,
    });
  });
});

describe('robotsRules', () => {
  it('disallows everything while the shop is not indexable, with no sitemap', () => {
    expect(robotsRules(ORIGIN, false)).toEqual({ rules: { userAgent: '*', disallow: '/' } });
  });

  it('disallows the personal pages in both languages and points to the sitemap', () => {
    const robots = robotsRules(ORIGIN, true);
    expect(robots.sitemap).toBe(`${ORIGIN}/sitemap.xml`);
    const rules = Array.isArray(robots.rules) ? robots.rules[0] : robots.rules;
    expect(rules?.allow).toBe('/');
    expect(rules?.disallow).toEqual(
      expect.arrayContaining(['/api/', '/account', '/en/account', '/checkout', '/en/orders']),
    );
    expect(rules?.disallow).not.toContain('/catalog');
  });
});

describe('sitemapEntries', () => {
  it('lists the home page, catalog, legal pages, categories and products in both languages', () => {
    const entries = sitemapEntries(ORIGIN, [{ slug: 'vzuttia' }], [{ slug: 'kedy' }], ['uk', 'en']);
    expect(entries.map((entry) => entry.url)).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/en`,
      `${ORIGIN}/catalog`,
      `${ORIGIN}/en/catalog`,
      ...['offer', 'privacy', 'delivery-payment', 'returns', 'contacts'].flatMap((page) => [
        `${ORIGIN}/${page}`,
        `${ORIGIN}/en/${page}`,
      ]),
      `${ORIGIN}/catalog/vzuttia`,
      `${ORIGIN}/en/catalog/vzuttia`,
      `${ORIGIN}/product/kedy`,
      `${ORIGIN}/en/product/kedy`,
    ]);
    expect(entries.at(-1)?.alternates).toEqual({
      languages: {
        uk: `${ORIGIN}/product/kedy`,
        en: `${ORIGIN}/en/product/kedy`,
        'x-default': `${ORIGIN}/product/kedy`,
      },
    });
  });

  it('leaves out a language that is turned off (#729)', () => {
    const entries = sitemapEntries(ORIGIN, [], [{ slug: 'kedy' }], ['uk']);
    expect(entries.filter(({ url }) => url.includes('/en'))).toEqual([]);
    expect(entries.at(-1)?.alternates?.languages).not.toHaveProperty('en');
  });
});

const category = (id: string, slug: string, parentId: string | null): Category => ({
  id,
  parentId,
  slug,
  name: slug,
  sortOrder: 0,
});

describe('categoryTrail', () => {
  const shoes = category('0193b6d0-0000-7000-8000-000000000001', 'vzuttia', null);
  const sneakers = category('0193b6d0-0000-7000-8000-000000000002', 'kedy', shoes.id);
  const kids = category('0193b6d0-0000-7000-8000-000000000003', 'dytiachi', sneakers.id);

  it('goes from the top level down to the category', () => {
    expect(categoryTrail([kids, shoes, sneakers], 'dytiachi').map((c) => c.slug)).toEqual([
      'vzuttia',
      'kedy',
      'dytiachi',
    ]);
  });

  it('is empty for an unknown slug, ends at a missing parent, and survives a loop', () => {
    expect(categoryTrail([shoes], 'nemaie')).toEqual([]);
    expect(categoryTrail([kids], 'dytiachi').map((c) => c.slug)).toEqual(['dytiachi']);
    const a = category(
      '0193b6d0-0000-7000-8000-00000000000a',
      'a',
      '0193b6d0-0000-7000-8000-00000000000b',
    );
    const b = category('0193b6d0-0000-7000-8000-00000000000b', 'b', a.id);
    expect(categoryTrail([a, b], 'a').map((c) => c.slug)).toEqual(['b', 'a']);
  });
});

describe('breadcrumbList', () => {
  it('numbers the steps from 1 with absolute addresses', () => {
    expect(
      breadcrumbList([
        { name: 'Головна', url: `${ORIGIN}/` },
        { name: 'Кеди', url: `${ORIGIN}/product/kedy` },
      ]),
    ).toEqual({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Головна', item: `${ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: 'Кеди', item: `${ORIGIN}/product/kedy` },
      ],
    });
  });
});
