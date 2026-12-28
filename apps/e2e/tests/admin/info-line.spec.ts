import type { Locator } from '@playwright/test';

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

    // It stays on the screen, with the header right below it.
    await hydrated(shop.getByRole('combobox').first());
    const top = async (part: Locator) => (await part.boundingBox())?.y;
    const height = (await line.boundingBox())?.height;
    const banner = shop.getByRole('banner');
    await shop.mouse.wheel(0, 500);
    await expect.poll(() => shop.evaluate(() => window.scrollY)).toBeGreaterThan(200);
    expect(await top(line)).toBe(0);
    expect(await top(banner)).toBe(height);
    // What the keyboard goes back up to stops below both.
    await shop.getByRole('contentinfo').getByRole('link').first().focus();
    for (let step = 0; step < 10; step += 1) {
      await shop.keyboard.press('Shift+Tab');
      const { y = 0, height: tall = 0 } = (await banner.boundingBox()) ?? {};
      expect(await top(shop.locator('main :focus'))).toBeGreaterThanOrEqual(y + tall);
    }

    // On a phone both hide on the way down and come back on the way up.
    await shop.setViewportSize({ width: 390, height: 800 });
    await shop.goto(`${STOREFRONT}/en`);
    await hydrated(shop.getByRole('combobox').first());
    await shop.evaluate(() => {
      window.scrollTo(0, 600);
    });
    await expect(line).not.toBeInViewport();
    await expect(banner).not.toBeInViewport();
    await shop.evaluate(() => {
      window.scrollBy(0, -60);
    });
    await expect.poll(() => top(line)).toBe(0);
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
