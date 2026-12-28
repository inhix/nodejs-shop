import { STOREFRONT } from '../../stack/stack-config.js';
import { checkAccessibility, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

test('an administrator puts a line above the shop’s header, and takes it off again (#735)', async ({
  browser,
  administrator,
}, testInfo) => {
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  await page.goto('/settings');
  const form = page.getByRole('region', { name: 'Рядок над шапкою магазину' });
  const save = form.getByRole('button', { name: 'Зберегти рядок' });
  await hydrated(save);
  const shown = form.getByLabel('Показувати рядок');
  await expect(shown).not.toBeChecked();

  const visitor = await browser.newContext({ viewport: { width: 1280, height: 600 } });
  const shop = await visitor.newPage();
  const line = shop.getByRole('complementary', { name: /^(Інформація магазину|Shop information)/ });
  await shop.goto(STOREFRONT);
  await expect(line).toHaveCount(0);

  await shown.check();
  await save.click();
  await expect(form.getByText('Впишіть текст українською')).toBeVisible();
  await expect(shown).toBeChecked();
  await form.getByLabel('Текст українською').fill('Доставка Новою Поштою по всій Україні');
  await form.getByLabel('Посилання').fill('https://other.example/page');
  await save.click();
  await expect(form.getByText('Це не сторінка вашого магазину.')).toBeVisible();
  await form.getByLabel('Посилання').fill(`${STOREFRONT}/ru/delivery-payment`);
  await checkAccessibility(page, testInfo, 'the settings with a line of information');
  await save.click();
  await expect(form.getByText('Покупці вже бачать рядок.')).toBeVisible();
  await expect(form.getByLabel('Посилання')).toHaveValue('/delivery-payment');

  try {
    // No English text yet: Ukrainian, marked as such, and the link keeps the visitor's language.
    await expect(async () => {
      await shop.goto(`${STOREFRONT}/en/catalog`);
      await expect(line).toHaveText('Доставка Новою Поштою по всій Україні', { timeout: 500 });
    }).toPass({ timeout: 15_000, intervals: [500] });
    await expect(line).toHaveAttribute('lang', 'uk');
    await checkAccessibility(shop, testInfo, 'the shop with a line of information');

    // It scrolls away; the header stays.
    await hydrated(shop.getByRole('combobox').first());
    await shop.mouse.wheel(0, 500);
    await expect(line).not.toBeInViewport();
    await expect.poll(async () => (await shop.getByRole('banner').boundingBox())?.y).toBe(0);
    await shop.mouse.wheel(0, -2000);
    await line.getByRole('link').click();
    await expect(shop).toHaveURL(`${STOREFRONT}/en/delivery-payment`);
  } finally {
    await shown.uncheck();
    await save.click();
    await expect(form.getByText('Рядок не показується.')).toBeVisible();
  }
  await expect(form.getByLabel('Текст українською')).toHaveValue(/Новою Поштою/);
  await expect(async () => {
    await shop.goto(STOREFRONT);
    await expect(line).toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 15_000, intervals: [500] });
  await visitor.close();
  await context.close();
});
