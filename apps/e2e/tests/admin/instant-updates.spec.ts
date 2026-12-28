import { randomBytes } from 'node:crypto';

import type { Page } from '@playwright/test';

import { STOREFRONT } from '../../stack/stack-config.js';
import { asStaff, create, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

const address = (name: string) => `${name}-${randomBytes(4).toString('hex')}`;

/** Opens a page of the shop again and again until it shows this. Far below its five minutes. */
async function showsSoon(page: Page, path: string, check: () => Promise<void>): Promise<void> {
  await expect(async () => {
    await page.goto(`${STOREFRONT}${path}`);
    await check();
  }).toPass({ timeout: 15_000, intervals: [500] });
}

test('what staff change shows in the shop at once, in both languages (#643)', async ({
  browser,
  staff,
}) => {
  const [categorySlug, slug, newSlug, other] = ['oksamyt', 'oksamyt', 'velvet', 'inshyi'].map(
    address,
  ) as [string, string, string, string];
  const category = await create('/admin/categories', {
    name: { uk: `Оксамит ${categorySlug}`, en: `Velvet ${categorySlug}` },
    slug: categorySlug,
    parentId: null,
  });
  const variants = () => [
    { sku: address('E2E'), price: { amount: 50_000, currency: 'UAH' }, attributes: {} },
  ];
  const product = await create('/admin/products', {
    categoryId: category.id,
    name: { uk: 'Оксамит синій', en: 'Blue velvet' },
    slug,
    status: 'active',
    variants: variants(),
  });
  await create('/admin/products', {
    categoryId: category.id,
    name: { uk: 'Інший оксамит' },
    slug: other,
    status: 'active',
    variants: variants(),
  });
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  const shop = await browser.newPage();
  const heading = shop.getByRole('heading', { level: 1 });
  const main = shop.getByRole('main');
  const menuEntry = (name: string) => main.getByRole('link', { name }).first();

  // Every page is kept now: without the message it would stay as it is for five minutes.
  await shop.goto(`${STOREFRONT}/product/${slug}`);
  await expect(heading).toHaveText('Оксамит синій');
  await shop.goto(`${STOREFRONT}/en/product/${slug}`);
  await expect(heading).toHaveText('Blue velvet');
  // The shop may still keep the categories from before this one was created, above.
  await showsSoon(shop, `/product/${other}`, () =>
    expect(menuEntry(`Оксамит ${categorySlug}`)).toBeVisible({ timeout: 500 }),
  );

  await page.goto(`/products/${product.id}`);
  const save = page.getByRole('button', { name: 'Зберегти', exact: true }).first();
  await hydrated(save);
  await page.getByLabel('Назва українською').fill('Оксамит зелений');
  await page.getByRole('button', { name: /^Англійська/ }).click();
  await page.getByLabel('Назва англійською').fill('Green velvet');
  await save.click();
  await expect(page.getByText('Збережено.')).toBeVisible();
  await showsSoon(shop, `/product/${slug}`, () =>
    expect(heading).toHaveText('Оксамит зелений', { timeout: 500 }),
  );
  await showsSoon(shop, `/en/product/${slug}`, () =>
    expect(heading).toHaveText('Green velvet', { timeout: 500 }),
  );

  // A category's name is on the pages of its products.
  await asStaff('PATCH', `/admin/categories/${category.id}`, {
    version: 1,
    name: { uk: `Велюр ${categorySlug}`, en: `Velour ${categorySlug}` },
  });
  await showsSoon(shop, `/product/${other}`, () =>
    expect(menuEntry(`Велюр ${categorySlug}`)).toBeVisible({ timeout: 500 }),
  );
  await showsSoon(shop, `/catalog/${categorySlug}`, () =>
    expect(heading).toHaveText(`Велюр ${categorySlug}`, { timeout: 500 }),
  );

  // A new address, then out of sale.
  await asStaff('PATCH', `/admin/products/${product.id}`, { version: 2, slug: newSlug });
  await showsSoon(shop, `/product/${slug}`, () =>
    expect(shop).toHaveURL(`${STOREFRONT}/product/${newSlug}`, { timeout: 500 }),
  );
  await asStaff('PATCH', `/admin/products/${product.id}`, { version: 3, status: 'draft' });
  await showsSoon(shop, `/product/${newSlug}`, () =>
    expect(heading).not.toHaveText('Оксамит зелений', { timeout: 500 }),
  );
  await shop.close();
  await context.close();
});
