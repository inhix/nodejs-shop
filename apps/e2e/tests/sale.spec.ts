import { checkAccessibility, expect, hydrated, test } from './shop.js';

/** One fabric is on sale (#752): 500 ₴ per metre, now 400 ₴. */
test('the sale page lists what is on sale, with the old price @phone', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Меню' });
  if (await menu.isVisible()) {
    await hydrated(menu);
    await menu.click();
  }
  await page.getByRole('link', { name: 'Знижки' }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/sale$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Знижки');
  await expect(page.getByText('1 товар', { exact: true })).toBeVisible();

  const card = page.getByRole('main').locator('a[href^="/product/"]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('400,00 ₴/м');
  await expect(card.locator('s')).toHaveText('500,00 ₴/м');
  await expect(card).toContainText('−20%');
  await checkAccessibility(page, testInfo, 'the sale page');

  await card.click();
  const main = page.getByRole('main');
  await expect(main.getByText('Знижка діє до 31 грудня включно')).toBeVisible();
  await expect(main.locator('s').first()).toHaveText('500,00 ₴/м');
  await checkAccessibility(page, testInfo, 'a product on sale');
});
