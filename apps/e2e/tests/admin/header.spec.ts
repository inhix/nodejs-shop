import type { Locator } from '@playwright/test';

import { expect, hydrated } from '../shop.js';
import { test } from './admin.js';

const box = async (locator: Locator) => {
  const { y = 0, height = 0 } = (await locator.boundingBox()) ?? {};
  return { top: y, bottom: y + height };
};

test('the header and the menu stay, and nothing hides behind them (#735)', async ({
  browser,
  administrator,
}) => {
  const context = await browser.newContext({
    storageState: administrator,
    viewport: { width: 1280, height: 420 },
  });
  const page = await context.newPage();
  const header = page.getByRole('banner');
  await page.goto('/pages/home');
  await hydrated(page.getByRole('button', { name: 'Зберегти сторінку' }));
  await page.mouse.move(700, 300);
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  expect((await box(header)).top).toBe(0);
  const tabs = page.getByRole('group', { name: 'Мова текстів' });
  // One pixel of the tabs is under the header's line.
  expect((await box(tabs)).top).toBeGreaterThanOrEqual((await box(header)).bottom - 1);

  // The keyboard goes back up the form: each field it reaches is below the tabs.
  await page.getByLabel('Друк: текст').filter({ visible: true }).focus();
  for (let step = 0; step < 8; step += 1) {
    await page.keyboard.press('Shift+Tab');
    const field = await box(page.locator('main :focus'));
    expect(field.top).toBeGreaterThanOrEqual((await box(tabs)).bottom);
  }

  // The menu is taller than this screen and scrolls by itself.
  const help = page.getByRole('navigation').getByRole('link', { name: 'Довідка' });
  const scrolled = await page.evaluate(() => window.scrollY);
  await help.scrollIntoViewIfNeeded();
  await expect(help).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);

  await page.goto('/products');
  await page.mouse.move(700, 300);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  const all = page.getByLabel('Усі на сторінці');
  expect((await box(all)).top).toBeGreaterThanOrEqual((await box(header)).bottom);

  await context.close();
});

test('on a phone the header scrolls away and leaves the room to the page (#735) @phone', async ({
  browser,
  administrator,
}) => {
  const context = await browser.newContext({
    storageState: administrator,
    viewport: { width: 390, height: 800 },
  });
  const page = await context.newPage();
  await page.goto('/pages/home');
  await page.evaluate(() => {
    window.scrollTo(0, 1500);
  });
  await expect(page.getByRole('banner')).not.toBeInViewport();
  const tabs = page.getByRole('group', { name: 'Мова текстів' });
  await expect.poll(async () => (await box(tabs)).top).toBe(0);
  await context.close();
});
