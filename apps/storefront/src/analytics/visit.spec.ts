import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { routing } from '../i18n/routing';
import { countedPage, referringSite, visitReportSchema } from './visit';

describe('countedPage (#676)', () => {
  it.each([
    ['/', '/'],
    ['/en', '/en'],
    ['/catalog', '/catalog'],
    ['/catalog/lon', '/catalog/lon'],
    ['/en/product/linen-blue', '/en/product/linen-blue'],
    ['/en/privacy', '/en/privacy'],
    ['/ru', '/ru'],
    ['/ru/product/lon', '/ru/product/lon'],
    ['/ru/sale', '/ru/sale'],
  ])('keeps the page %s', (path, page) => {
    expect(countedPage(path)).toBe(page);
  });

  it.each([
    ['/orders/0193b6d0-0000-7000-8000-000000000001', '/orders'],
    ['/en/orders/0193b6d0-0000-7000-8000-000000000001', '/en/orders'],
    ['/account', '/account'],
    ['/account/orders/0193b6d0-0000-7000-8000-000000000001', '/account'],
  ])('leaves out whose page %s is', (path, page) => {
    expect(countedPage(path)).toBe(page);
  });

  it('counts every page the shop has, in every language', () => {
    const app = join(import.meta.dirname, '../app/[locale]');
    const pages = readdirSync(app, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('page.tsx') && !file.includes('[...rest]'))
      .map((file) =>
        `/${file}`
          .replace(/\/page\.tsx$/, '')
          .replace(/\/\([^)]+\)/g, '')
          .replace(/\[\w+\]/g, 'lon'),
      );
    expect(pages.length).toBeGreaterThan(20);
    for (const locale of routing.locales) {
      const prefix = locale === routing.defaultLocale ? '' : `/${locale}`;
      for (const page of pages) {
        const path = `${prefix}${page}` || '/';
        expect(countedPage(path), path).toBeDefined();
      }
    }
  });

  it.each([
    '',
    'catalog',
    '/nothing',
    '/english',
    '/uk/catalog',
    '/accounts',
    '/orders/',
    '/product/olena@example.com',
    '/product/a/b',
    '/catalog?q=olena',
    '/reset-password#token=secret',
    '//elsewhere.example/',
  ])('does not count %s', (path) => {
    expect(countedPage(path)).toBeUndefined();
  });
});

describe('referringSite', () => {
  const shop = 'https://shop.example';

  it('keeps only the site', () => {
    expect(referringSite('https://search.example/find?q=olena#me', shop)).toBe(
      'https://search.example/',
    );
  });

  it.each(['https://shop.example/catalog?q=a', 'android-app://mail', 'nonsense', ''])(
    'leaves out %s',
    (referrer) => {
      expect(referringSite(referrer, shop)).toBeUndefined();
    },
  );
});

describe('visitReportSchema', () => {
  it.each([
    { kind: 'page', path: '/', title: 'Пошук: Олена' },
    { kind: 'page', path: '/', campaign: { q: 'Олена' } },
    { kind: 'page', path: 'a'.repeat(301) },
    { kind: 'step', step: 'order' },
    { kind: 'step', step: 'cart' },
  ])('refuses %j', (report) => {
    expect(visitReportSchema.safeParse(report).success).toBe(false);
  });
});
