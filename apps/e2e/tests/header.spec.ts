import type { Page } from '@playwright/test';

import { expect, hydrated, test } from './shop.js';

const header = (page: Page) => page.getByRole('banner');
/** Where the header is: 0 is the top of the screen, less is above it. */
const top = async (page: Page) => (await header(page).boundingBox())?.y;
const bottomOfHeader = async (page: Page) => {
  const box = await header(page).boundingBox();
  return (box?.y ?? 0) + (box?.height ?? 0);
};

async function openHome(page: Page): Promise<void> {
  await page.goto('/');
  await hydrated(page.getByRole('combobox', { name: 'Пошук' }).first());
}

test('the header stays on the screen, and covers nothing people go to (#735)', async ({ page }) => {
  await openHome(page);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  expect(await top(page)).toBe(0);

  // The keyboard goes back up the page: each link it reaches is below the header.
  await page.getByRole('contentinfo').getByRole('link').first().focus();
  for (let step = 0; step < 15; step += 1) {
    await page.keyboard.press('Shift+Tab');
    const box = await page.locator('main :focus').boundingBox();
    expect(box?.y).toBeGreaterThanOrEqual(await bottomOfHeader(page));
  }

  await page.goto('/#print');
  const print = page.getByRole('heading', { name: 'Друк на тканині' });
  await expect(print).toBeInViewport();
  expect((await print.boundingBox())?.y).toBeGreaterThanOrEqual(await bottomOfHeader(page));
});

test('the categories under the header scroll by themselves on a low screen (#735)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 240 });
  await openHome(page);
  await page.mouse.wheel(0, 600);
  await page.getByRole('button', { name: 'Категорії' }).click();
  const last = header(page).getByRole('link', { name: 'Нитки' });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await top(page)).toBe(0);
});

test("a phone's header hides on the way down and comes back on the way up (#735) @phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openHome(page);
  await page.evaluate(() => {
    window.scrollTo(0, 900);
  });
  await expect(header(page)).not.toBeInViewport();
  await page.evaluate(() => {
    window.scrollBy(0, -60);
  });
  await expect.poll(() => top(page)).toBe(0);

  // The search fills the screen under the field, wherever the page is.
  const search = page.getByRole('combobox', { name: 'Пошук' });
  const scrolled = await page.evaluate(() => window.scrollY);
  await search.click();
  await page.keyboard.type('ба');
  const panel = page.getByRole('listbox');
  await expect(panel).toBeInViewport();
  const field = await search.boundingBox();
  const list = await panel.boundingBox();
  expect(list?.y).toBeGreaterThanOrEqual((field?.y ?? 0) + (field?.height ?? 0));
  expect(list?.y).toBeLessThan(200);
  // And the page behind it has not moved.
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  // While it is in use, the header does not go away.
  await page.evaluate(() => {
    window.scrollBy(0, 300);
  });
  expect(await top(page)).toBe(0);
  await page.getByRole('button', { name: 'Скасувати' }).click();

  // The keyboard brings a hidden header back.
  await page.evaluate(() => {
    window.scrollBy(0, 300);
  });
  await expect(header(page)).not.toBeInViewport();
  await page.keyboard.press('Tab');
  await header(page).getByRole('link').first().focus();
  await expect.poll(() => top(page)).toBe(0);
});
