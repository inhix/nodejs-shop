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

test('"Каталог" in the header opens the categories by hover and by keyboard', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the header has the sections from 1024 px');
  await page.goto('/catalog');
  // The catalog page no longer lists them itself (owner, #381).
  await expect(page.getByRole('complementary').getByRole('link', { name: 'Взуття' })).toHaveCount(
    0,
  );

  const nav = page.getByRole('navigation', { name: 'Основні розділи' });
  const toggle = nav.getByRole('button', { name: 'Категорії' });
  await hydrated(toggle);
  await nav.getByRole('link', { name: 'Каталог' }).hover();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const shoes = nav.getByRole('link', { name: 'Взуття' });
  await expect(shoes).toBeVisible();
  await checkAccessibility(page, testInfo, 'the catalog menu');
  await shoes.click();
  await expect(page).toHaveURL(/\/catalog\/vzuttia$/);
  await expect(shoes).toBeHidden();

  // Keyboard: the arrow opens it, Escape closes it and returns the focus to the arrow.
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: 'Тканини' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
});

test('the header search opens the catalog with the query, and keeps it in the field', async ({
  page,
}) => {
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Пошук товарів' });
  await hydrated(search);
  await search.fill('Кеди');
  await search.press('Enter');

  await expect(page).toHaveURL(/\/catalog\?q=%D0%9A%D0%B5%D0%B4%D0%B8$/);
  await expect(page.getByRole('link', { name: /Кеди/ }).first()).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Пошук товарів' })).toHaveValue('Кеди');
});

test('the search panel offers recent searches, opens one from the keyboard and forgets it', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'keyboard use of the panel');
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Пошук товарів' });
  await hydrated(search);
  await search.fill('Кеди');
  await search.press('Enter');
  await expect(page).toHaveURL(/\/catalog\?q=/);

  await page.goto('/');
  await hydrated(search);
  await search.focus();
  const panel = page.getByRole('listbox', { name: 'Підказки пошуку' });
  const recent = panel.getByRole('option', { name: 'Кеди' });
  await expect(recent).toBeVisible();
  await expect(panel.getByRole('option', { name: 'Взуття' })).toBeVisible();
  await expect(search).toHaveAttribute('aria-expanded', 'true');
  await checkAccessibility(page, testInfo, 'the search panel');

  await search.press('ArrowDown');
  await expect(recent).toHaveAttribute('aria-selected', 'true');
  await search.press('Delete');
  await expect(recent).toBeHidden();

  await search.fill('взу');
  await expect(panel.getByRole('option').first()).toHaveText('Шукати «взу»');
  await search.press('ArrowDown');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(page).toHaveURL(/\/catalog\/vzuttia$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Взуття');
});

test('on the phone the search panel fills the screen and closes with Скасувати @phone', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the full-screen panel is for narrow screens');
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Пошук товарів' });
  await hydrated(search);
  await search.click();
  const panel = page.getByRole('listbox', { name: 'Підказки пошуку' });
  await expect(panel.getByRole('option', { name: 'Взуття' })).toBeVisible();
  await checkAccessibility(page, testInfo, 'the phone search panel');

  await page.getByRole('button', { name: 'Скасувати' }).click();
  await expect(panel).toBeHidden();

  await search.click();
  await panel.getByRole('option', { name: 'Увесь каталог' }).click();
  await expect(page).toHaveURL(/\/catalog$/);
});
