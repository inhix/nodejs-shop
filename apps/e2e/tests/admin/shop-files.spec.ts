import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Page } from '@playwright/test';

import { SHOP_NAMES, STOREFRONT } from '../../stack/stack-config.js';
import { asStaff, checkAccessibility, create, expect } from '../shop.js';
import { test } from './admin.js';

const PICTURES = join(import.meta.dirname, '..', '..', 'shop-files');

async function sharedImage(page: Page, path: string): Promise<string | null> {
  await page.goto(`${STOREFRONT}${path}`);
  return page.locator('meta[property="og:image"]').first().getAttribute('content');
}

// The storefront of this stack has a folder with pictures; the other one shows its name as text.
test('the shop shows its own logo, tab icon and picture for links (#666) @phone', async ({
  page,
}, testInfo) => {
  await page.goto(STOREFRONT);
  const home = page.getByRole('banner').getByRole('link', { name: SHOP_NAMES.SHOP_NAME_UK });
  const logo = home.getByRole('img');
  await expect
    .poll(() => logo.evaluate((shown: HTMLImageElement) => shown.naturalWidth))
    .toBeGreaterThan(0);
  const box = await logo.boundingBox();
  expect(box?.height).toBe(40);
  expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(4, 1);
  await expect(page.getByRole('contentinfo')).toContainText(SHOP_NAMES.SHOP_NAME_UK);
  await checkAccessibility(page, testInfo, 'the home page with a logo');

  const icon = await page.locator('link[rel="icon"]').getAttribute('href');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', icon ?? '');
  const file = await page.request.get(new URL(icon ?? '', STOREFRONT).href);
  expect(file.headers()['content-type']).toBe('image/png');
  expect(await file.body()).toEqual(readFileSync(join(PICTURES, 'icon.png')));

  // An SVG opened by itself is a page of the shop's address: it may not run anything.
  const drawing = await page.request.get(
    new URL((await logo.getAttribute('src')) ?? '', STOREFRONT).href,
  );
  expect(drawing.headers()['content-security-policy']).toContain('sandbox');

  const data = await page.locator('script[type="application/ld+json"]').allTextContents();
  expect(data.find((text) => text.includes('"Organization"'))).toContain(
    `"logo":"${STOREFRONT}/shop-files/logo.svg?v=`,
  );
});

test('a shared link shows the page’s own photo, else the shop’s picture (#666)', async ({
  page,
}) => {
  const slug = `foto-${randomBytes(4).toString('hex')}`;
  const category = await create('/admin/categories', {
    name: { uk: 'З фото', en: 'With a photo' },
    slug,
    parentId: null,
  });
  await create('/admin/products', {
    categoryId: category.id,
    name: { uk: 'Без фото', en: 'No photo' },
    slug,
    status: 'active',
    variants: [{ sku: slug, price: { amount: 5_000, currency: 'UAH' }, attributes: {} }],
  });
  const ofShop = new RegExp(`^${STOREFRONT}/shop-files/share\\.png\\?v=`);
  for (const path of ['/', '/en/catalog', '/offer', `/catalog/${slug}`, `/product/${slug}`]) {
    expect(await sharedImage(page, path), path).toMatch(ofShop);
  }
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'Без фото');
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute(
    'content',
    SHOP_NAMES.SHOP_NAME_UK,
  );

  const upload = await asStaff<{ key: string; url: string; fields: Record<string, string> }>(
    'POST',
    `/admin/categories/${category.id}/image/uploads`,
    { contentType: 'image/png' },
  );
  const form = new FormData();
  for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
  form.append('file', new Blob([Uint8Array.from(readFileSync(join(PICTURES, 'icon.png')))]));
  expect((await fetch(upload.url, { method: 'POST', body: form })).ok).toBe(true);
  await asStaff('PUT', `/admin/categories/${category.id}/image`, {
    version: 1,
    key: upload.key,
  });
  await expect
    .poll(() => sharedImage(page, `/catalog/${slug}`), { timeout: 20_000 })
    .toContain(`/categories/${category.id}/`);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', /^З фото/);
});

test('the legal pages show the shop’s own texts with the seller’s details (#666)', async ({
  page,
}) => {
  for (const [path, title] of [
    ['/offer', 'Договір прикладу'],
    ['/privacy', 'Приватність прикладу'],
    ['/delivery-payment', 'Доставка прикладу'],
    ['/returns', 'Повернення прикладу'],
    ['/contacts', 'Контакти прикладу'],
    ['/en/returns', 'Example returns'],
    // The example has no Russian texts: the Ukrainian ones, not this repository's general ones.
    ['/ru/returns', 'Повернення прикладу'],
  ] as const) {
    await page.goto(`${STOREFRONT}${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(page.getByRole('main')).toContainText('ФОП Приклад & Ко');
  }
});

test('a page without a translation says it is Ukrainian, not that it is translated (#765)', async ({
  page,
}) => {
  const notice = (words: RegExp) => page.getByRole('main').getByText(words);
  await page.goto(`${STOREFRONT}/en/delivery-payment`);
  await expect(notice(/Ukrainian version/)).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveCount(0);

  await page.goto(`${STOREFRONT}/ru/delivery-payment`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Доставка прикладу');
  await expect(page.locator('main [lang="uk"] h1')).toBeVisible();
  await expect(notice(/украинская версия/)).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('link[hreflang="ru"]')).toHaveCount(0);
});
