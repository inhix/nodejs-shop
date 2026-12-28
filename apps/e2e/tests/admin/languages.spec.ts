import { STOREFRONT } from '../../stack/stack-config.js';
import { checkAccessibility, expect, hydrated, stack } from '../shop.js';
import { test } from './admin.js';

test('an administrator turns English off and on again, and the shop follows at once (#729)', async ({
  browser,
  administrator,
}, testInfo) => {
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  await page.goto('/settings');
  const save = page.getByRole('button', { name: 'Зберегти мови' });
  await hydrated(save);
  const english = page.getByLabel('Англійська', { exact: true });
  await expect(page.getByLabel('Українська', { exact: true })).toBeDisabled();
  await expect(english).toBeChecked();

  // Seen in English before, so the shop has its page ready.
  const product = `/product/${stack().products.fabric}`;
  const visitor = await browser.newContext();
  const shop = await visitor.newPage();
  const switcher = shop.getByRole('contentinfo').getByRole('link', { name: 'English' });
  await shop.goto(`${STOREFRONT}/en${product}`);
  await expect(switcher).toBeVisible();

  try {
    await english.uncheck();
    await save.click();
    await expect(page.getByText('Мови збережено.')).toBeVisible();
    await expect(english).not.toBeChecked();
    await checkAccessibility(page, testInfo, 'the settings with a language off');

    await expect(async () => {
      await shop.goto(`${STOREFRONT}/en${product}?from=mail`);
      expect(shop.url()).toBe(`${STOREFRONT}${product}?from=mail`);
    }).toPass({ timeout: 15_000, intervals: [500] });
    await expect(shop.locator('html')).toHaveAttribute('lang', 'uk');
    await expect(switcher).toHaveCount(0);
    await expect(shop.locator('link[hreflang="en"]')).toHaveCount(0);
  } finally {
    // The other tests open English pages.
    await english.check();
    await save.click();
    await expect(english).toBeChecked();
  }

  await expect(async () => {
    await shop.goto(`${STOREFRONT}/en${product}`);
    await expect(switcher).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000, intervals: [500] });
  await visitor.close();
  await context.close();
});
