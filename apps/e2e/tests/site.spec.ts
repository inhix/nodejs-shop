import { checkAccessibility, expect, hydrated, test } from './shop.js';

test('the phone menu lists the categories and closes on the way to one @phone', async ({
  page,
}, testInfo) => {
  // From 1024 px the header shows the sections itself and has no menu button.
  test.skip(testInfo.project.name !== 'phone', 'the menu is for narrow screens');
  await page.goto('/');
  const open = page.getByRole('button', { name: 'Меню' });
  await hydrated(open);
  await open.click();

  const menu = page.getByRole('dialog', { name: 'Меню' });
  await expect(menu.getByRole('link', { name: 'Каталог' })).toBeVisible();
  const category = menu.getByRole('link', { name: 'Взуття' });
  await expect(category).toBeVisible();
  await checkAccessibility(page, testInfo, 'the phone menu');

  await category.click();
  await expect(page).toHaveURL(/\/catalog\/vzuttia$/);
  await expect(menu).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Взуття');
});

test('the header search opens the catalog with the query, and keeps it in the field', async ({
  page,
}) => {
  await page.goto('/');
  const search = page.getByRole('searchbox', { name: 'Пошук товарів' });
  await hydrated(search);
  await search.fill('Кеди');
  await search.press('Enter');

  await expect(page).toHaveURL(/\/catalog\?q=%D0%9A%D0%B5%D0%B4%D0%B8$/);
  await expect(page.getByRole('link', { name: /Кеди/ }).first()).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Пошук товарів' })).toHaveValue('Кеди');
});
