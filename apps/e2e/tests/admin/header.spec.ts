import type { Locator } from '@playwright/test';

import { checkAccessibility, expect, hydrated } from '../shop.js';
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

test('on a phone the sections are in a menu, and the header leaves room for the page @phone', async ({
  browser,
  administrator,
  contextOptions,
}, testInfo) => {
  const context = await browser.newContext({ ...contextOptions, storageState: administrator });
  const page = await context.newPage();
  await page.goto('/pages/home');
  const menu = page.getByRole('button', { name: 'Меню' });
  await hydrated(menu);
  // The page starts under the header, not under a list of sections.
  expect((await box(page.getByRole('heading', { level: 1 }))).top).toBeLessThan(160);
  await page.evaluate(() => {
    window.scrollTo(0, 1500);
  });
  const header = page.getByRole('banner');
  const tabs = page.getByRole('group', { name: 'Мова текстів' });
  expect((await box(header)).top).toBe(0);
  await expect
    .poll(async () => (await box(tabs)).top)
    .toBeGreaterThanOrEqual((await box(header)).bottom - 1);
  // One row of tabs, or a field hides behind them once the phone's keyboard is open.
  expect((await box(tabs)).bottom - (await box(tabs)).top).toBeLessThan(60);
  // The helper's button is in the header, over no part of the page.
  const helper = page.getByRole('button', { name: 'Помічник' });
  expect((await box(helper)).bottom).toBeLessThan((await box(header)).bottom);

  await menu.click();
  const dialog = page.getByRole('dialog', { name: 'Меню' });
  await expect(dialog.getByRole('link', { name: 'Сторінки' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(dialog.getByRole('button', { name: 'Вийти' })).toBeVisible();
  await checkAccessibility(page, testInfo, "the admin's menu on a phone");
  await dialog.getByRole('link', { name: 'Замовлення' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Замовлення');
  await expect(dialog).toBeHidden();
  // The section already open closes it too.
  await menu.click();
  await dialog.getByRole('link', { name: 'Замовлення' }).click();
  await expect(dialog).toBeHidden();
  await context.close();
});
