import AxeBuilder from '@axe-core/playwright';

import { expect, hydrated } from '../shop.js';
import { choose, test } from './admin.js';

test('a list is worked with the keyboard, and the filter gets what it shows (#747)', async ({
  browser,
  staff,
}) => {
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto('/products');
  const status = page.getByRole('combobox', { name: 'Статус' });
  await hydrated(status);
  await status.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: 'Усі статуси' })).toBeFocused();
  // Only the list: axe reports the page behind it, which is hidden from screen readers while the
  // focus cannot leave the list.
  const { violations } = await new AxeBuilder({ page }).include('[role="listbox"]').analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('option', { name: 'Усі статуси' })).toBeFocused();
  // A choice's first letter goes to it, as in the browser's own lists. Playwright's keyboard has no
  // Cyrillic keys: it would paste the letter, which is no key press.
  await page.locator(':focus').dispatchEvent('keydown', { key: 'Ч' });
  await expect(page.getByRole('option', { name: 'Чернетка' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Чернетка');
  await expect(status).toBeFocused();
  await page.getByRole('button', { name: 'Показати' }).click();
  await expect(page).toHaveURL(/status=draft/);
  await expect(status).toHaveText('Чернетка');
  // Closed without choosing: nothing changes.
  await status.click();
  await page.keyboard.press('Escape');
  await expect(status).toHaveText('Чернетка');
  await page.getByRole('link', { name: 'Скинути' }).click();
  await expect(status).toHaveText('Усі статуси');
  await context.close();
});

test('a list on a phone fits the screen @phone', async ({ browser, contextOptions, staff }) => {
  const context = await browser.newContext({ ...contextOptions, storageState: staff });
  const page = await context.newPage();
  await page.goto('/orders?view=all');
  const status = page.getByRole('combobox', { name: 'Статус' });
  await hydrated(status);
  await status.click();
  const options = page.getByRole('option');
  await expect(options.first()).toBeVisible();
  const width = page.viewportSize()?.width ?? 0;
  const box = await page.getByRole('listbox').boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
  expect((await options.first().boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Escape');
  await choose(status, 'Скасовано');
  await context.close();
});
