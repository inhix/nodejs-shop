import { randomBytes } from 'node:crypto';

import type { Page } from '@playwright/test';

import { STOREFRONT } from '../../stack/stack-config.js';
import { checkAccessibility, create, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

const address = (name: string) => `${name}-${randomBytes(4).toString('hex')}`;

/** What a search engine reads on a page of the shop. */
async function searchTexts(page: Page, path: string) {
  await page.goto(`${STOREFRONT}${path}`);
  const description = page.locator('meta[name="description"]');
  return {
    title: (await page.title()).replace(/ \| .*$/, ''),
    description:
      (await description.count()) === 0 ? null : await description.getAttribute('content'),
  };
}

test('staff write a category text and how pages look in Google, and the shop shows them (#630)', async ({
  browser,
  staff,
}, testInfo) => {
  const [categorySlug, productSlug] = [address('tasma'), address('tasma')];
  const category = await create('/admin/categories', {
    name: { uk: 'Мереживо', en: 'Lace' },
    slug: categorySlug,
    parentId: null,
  });
  const product = await create('/admin/products', {
    categoryId: category.id,
    name: { uk: 'Мереживо біле', en: 'White lace' },
    description: { uk: 'Тонке.\n\nНе колеться.' },
    slug: productSlug,
    status: 'active',
    variants: [{ sku: address('E2E'), price: { amount: 5_000, currency: 'UAH' }, attributes: {} }],
  });
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();

  await page.goto(`/categories/${category.id}`);
  const save = page.getByRole('button', { name: 'Зберегти', exact: true }).first();
  await hydrated(save);
  await page
    .getByLabel('Текст про категорію українською')
    .fill('Мереживо для білизни.\n\nІ для суконь.');
  await page.getByText('Як сторінка виглядає в Google').click();
  await page.getByLabel('Заголовок для Google українською').fill('Мереживо на метраж');
  const preview = page.getByRole('figure', { name: 'Приблизно так у Google', exact: true });
  await expect(preview).toContainText('Мереживо на метраж');
  // Typed above and not saved yet.
  await expect(preview).toContainText('Мереживо для білизни. І для суконь.');
  await expect(page.getByText('18 символів, радимо до 60')).toBeVisible();
  await checkAccessibility(page, testInfo, 'the category form with its search texts');
  await save.click();
  await expect(page.getByText('Збережено.')).toBeVisible();

  await page.goto(`/products/${product.id}`);
  const saveProduct = page.getByRole('button', { name: 'Зберегти', exact: true }).first();
  await hydrated(saveProduct);
  await page.getByText('Як сторінка виглядає в Google').click();
  await page.getByLabel('Опис для Google англійською').fill('Lace');
  await saveProduct.click();
  // English alone is refused, at the Ukrainian field.
  await expect(page.getByText(/Спершу заповніть це поле українською/)).toBeVisible();
  await page.getByLabel('Опис для Google українською').fill('М’яке мереживо');
  await saveProduct.click();
  await expect(page.getByText('Збережено.')).toBeVisible();

  const catalog = `/catalog/${categorySlug}`;
  expect(await searchTexts(page, catalog)).toEqual({
    title: 'Мереживо на метраж',
    description: 'Мереживо для білизни. І для суконь.',
  });
  // Headed by its topic, not by the same words on every category (owner).
  const about = page.getByRole('region', { name: 'Мереживо на метраж' });
  await expect(about).toContainText('І для суконь.');
  await checkAccessibility(page, testInfo, 'a category with its text');
  // No English title: the English name, not the Ukrainian title.
  expect((await searchTexts(page, `/en${catalog}`)).title).toBe('Lace');
  await expect(page.getByRole('heading', { level: 2, name: 'Lace', exact: true })).toBeVisible();
  expect(await searchTexts(page, `${catalog}?sort=price_asc`)).toEqual({
    title: 'Мереживо',
    description: null,
  });
  await expect(about).toHaveCount(0);

  expect(await searchTexts(page, `/product/${productSlug}`)).toEqual({
    title: 'Мереживо біле',
    description: 'М’яке мереживо',
  });
  expect(await searchTexts(page, `/en/product/${productSlug}`)).toEqual({
    title: 'White lace',
    description: 'Lace',
  });
  await context.close();
});
