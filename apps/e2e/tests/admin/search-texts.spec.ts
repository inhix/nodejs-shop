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
    description: { uk: '### Яке воно\n\n**Тонке**.\n\n- не колеться' },
    slug: productSlug,
    status: 'active',
    variants: [{ sku: address('E2E'), price: { amount: 5_000, currency: 'UAH' }, attributes: {} }],
  });
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();

  await page.goto(`/categories/${category.id}`);
  const save = page.getByRole('button', { name: 'Зберегти', exact: true }).first();
  await hydrated(save);
  const text = page.getByRole('textbox', { name: 'Текст про категорію українською' });
  const tools = page.getByRole('toolbar', { name: 'Оформлення: Текст про категорію українською' });
  const tool = (name: string) => tools.getByRole('button', { name, exact: true });
  // The buttons work before the text was touched, and take the cursor into it.
  await expect(tool('Заголовок')).toHaveAttribute('aria-disabled', 'false');
  await expect(tool('Посилання')).toHaveAttribute('aria-disabled', 'true');
  await tool('Заголовок').click();
  await page.keyboard.type('Як вибрати');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Мереживо для ');
  await tool('Жирний').click();
  await expect(tool('Жирний')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('білизни');
  await tool('Жирний').click();
  await page.keyboard.type('.');
  await page.keyboard.press('Enter');
  await tool('Список').click();
  await page.keyboard.type('І для суконь');
  for (let left = 'І для суконь'.length; left > 0; left--) {
    await page.keyboard.press('Shift+ArrowLeft');
  }
  // The link box opens over the page: neither the text nor the page moves (owner).
  await page.setViewportSize({ width: 1280, height: 500 });
  await text.evaluate((element) => {
    element.scrollIntoView({ block: 'end' });
  });
  const place = () =>
    text.evaluate((element) => [
      Math.round(window.scrollY),
      Math.round(element.getBoundingClientRect().top),
      document.documentElement.scrollHeight,
    ]);
  const before = await place();
  await tool('Посилання').click();
  await expect(page.getByLabel('Адреса посилання')).toBeFocused();
  expect(await place()).toEqual(before);
  await page.getByLabel('Адреса посилання').fill('не адреса');
  // Enter adds the link; in another field it would save the form.
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Перевірте адресу/)).toBeVisible();
  await page.getByLabel('Адреса посилання').fill('/catalog');
  await checkAccessibility(page, testInfo, 'the link box of a text');
  await page.keyboard.press('Enter');
  await expect(text.getByRole('link', { name: 'І для суконь' })).toHaveAttribute(
    'href',
    '/catalog',
  );
  await expect(text).toBeFocused();
  expect(await place()).toEqual(before);
  await page.getByText('Як сторінка виглядає в Google').click();
  await page.getByLabel('Заголовок для Google українською').fill('Мереживо на метраж');
  const preview = page.getByRole('figure', { name: 'Приблизно так у Google', exact: true });
  await expect(preview).toContainText('Мереживо на метраж');
  await expect(page.getByText('18 символів, радимо до 60')).toBeVisible();
  // Typed above and not saved yet, without the formatting.
  await expect(preview).toContainText('Як вибрати Мереживо для білизни. І для суконь');
  await checkAccessibility(page, testInfo, 'the category form with its search texts');
  await save.click();
  await expect(page.getByText('Збережено.')).toBeVisible();

  // Opened again with its formatting.
  await page.reload();
  await expect(text.getByRole('heading', { name: 'Як вибрати' })).toBeVisible();
  await expect(text.getByRole('strong')).toHaveText('білизни');
  await expect(text.getByRole('link')).toHaveText('І для суконь');
  // One stop for Tab, then the arrow keys.
  await tool('Заголовок').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tool('Підзаголовок')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(text).toBeFocused();

  await page.goto(`/products/${product.id}`);
  const saveProduct = page.getByRole('button', { name: 'Зберегти', exact: true }).first();
  await hydrated(saveProduct);
  await page.getByText('Як сторінка виглядає в Google').click();
  await page.getByRole('button', { name: /^Англійська/ }).click();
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
    description: 'Як вибрати Мереживо для білизни. І для суконь',
  });
  // Formatted as staff wrote it, under their own heading (#636).
  const about = page.getByRole('heading', { level: 2, name: 'Як вибрати', exact: true });
  await expect(about).toBeVisible();
  await expect(page.getByRole('main').getByRole('strong')).toHaveText('білизни');
  await expect(
    page.getByRole('main').getByRole('listitem').getByRole('link', { name: 'І для суконь' }),
  ).toHaveAttribute('href', '/catalog');
  await checkAccessibility(page, testInfo, 'a category with its text');
  // A changed text is there on the next visit, in both languages (owner).
  await searchTexts(page, `/en${catalog}`);
  await page.goto(`/categories/${category.id}`);
  const english = page.getByRole('textbox', { name: 'Текст про категорію англійською' });
  await hydrated(save);
  await page.getByRole('button', { name: /^Англійська/ }).click();
  await english.fill('For dresses.');
  await page.getByRole('button', { name: /^Українська/ }).click();
  await text.fill('Для суконь.');
  await save.click();
  await expect(page.getByText('Збережено.')).toBeVisible();
  expect((await searchTexts(page, catalog)).description).toBe('Для суконь.');
  expect((await searchTexts(page, `/en${catalog}`)).description).toBe('For dresses.');

  // No English title: the English name, not the Ukrainian title.
  expect((await searchTexts(page, `/en${catalog}`)).title).toBe('Lace');
  expect(await searchTexts(page, `${catalog}?sort=price_asc`)).toEqual({
    title: 'Мереживо',
    description: null,
  });
  await expect(about).toHaveCount(0);

  expect(await searchTexts(page, `/product/${productSlug}`)).toEqual({
    title: 'Мереживо біле',
    description: 'М’яке мереживо',
  });
  await expect(
    page.getByRole('region', { name: 'Опис' }).getByRole('heading', { level: 3 }),
  ).toHaveText('Яке воно');
  await checkAccessibility(page, testInfo, 'a product with a formatted description');
  expect(await searchTexts(page, `/en/product/${productSlug}`)).toEqual({
    title: 'White lace',
    description: 'Lace',
  });
  await context.close();
});
