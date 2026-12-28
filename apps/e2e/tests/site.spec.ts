import { SHOP_NAMES } from '../stack/stack-config.js';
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

test('typing suggests categories and products, and a picked product opens @phone', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Пошук товарів' });
  await hydrated(search);
  await search.click();
  await search.fill('ткани');
  const panel = page.getByRole('listbox', { name: 'Підказки пошуку' });
  const products = panel.getByRole('group', { name: 'Товари' }).getByRole('option');
  await expect(products).toHaveCount(4);
  // The only "Тканина" with stock comes first; the rest say that they are sold out.
  await expect(products.first()).toHaveText('Тканина 01 від 500,00 ₴/м');
  await expect(products.nth(1)).toContainText('Немає в наявності');
  await expect(panel.getByRole('group', { name: 'Категорії' }).getByRole('option')).toHaveText([
    'Тканини 24 тканини',
  ]);
  await expect(page.getByRole('status').filter({ hasText: '5 підказок' })).toBeAttached();
  await checkAccessibility(page, testInfo, 'the search panel with suggestions');

  await products.first().click();
  await expect(page).toHaveURL(/\/product\//);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Тканина 01');
});

test('the highlight stays on its row when suggestions arrive', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'keyboard use of the panel');
  let answer: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/suggestions?*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { categories: Record<string, unknown>[] };
    const [shoes] = body.categories;
    await wait;
    // Another category above the one that is highlighted by then.
    const other = { ...shoes, id: '01a29061-dd48-7839-9714-50a724984ecb', slug: 'x', name: 'Інша' };
    await route.fulfill({ json: { ...body, categories: [other, ...body.categories] } });
  });
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Пошук товарів' });
  await hydrated(search);
  await search.fill('взу');
  const panel = page.getByRole('listbox', { name: 'Підказки пошуку' });
  const shoes = panel.getByRole('option', { name: 'Взуття' });
  await expect(shoes).toBeVisible();
  await search.press('ArrowDown');
  await search.press('ArrowDown');
  await expect(shoes).toHaveAttribute('aria-selected', 'true');

  answer();
  await expect(panel.getByRole('option', { name: 'Інша' })).toBeVisible();
  await expect(shoes).toHaveAttribute('aria-selected', 'true');
  await search.press('Enter');
  await expect(page).toHaveURL(/\/catalog\/vzuttia$/);
});

test('the panel shows popular searches, and one picked becomes a recent one @phone', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Пошук товарів' });
  await hydrated(search);
  await search.click();
  const panel = page.getByRole('listbox', { name: 'Підказки пошуку' });
  const popular = panel.getByRole('group', { name: 'Часто шукають' }).getByRole('option');
  // Not «рідкісне»: too few searches.
  await expect(popular).toHaveText(['шапка']);
  await checkAccessibility(page, testInfo, 'the search panel with popular searches');
  await search.fill('ша');
  await expect(popular).toHaveText(['шапка']);

  await popular.click();
  await expect(page).toHaveURL(/\/catalog\?q=%D1%88%D0%B0%D0%BF%D0%BA%D0%B0$/);
  await expect(page.getByRole('link', { name: /Шапка/ }).first()).toBeVisible();

  await page.goto('/');
  await hydrated(search);
  await search.click();
  await expect(
    panel.getByRole('group', { name: 'Нещодавно ви шукали' }).getByRole('option'),
  ).toHaveText(['шапка']);
  await expect(popular).toHaveCount(0);
});

// #666: a page made during the build would keep the neutral name. Password reset and email
// confirmation once were, and a product's page is kept in memory, so they are here too.
test('every page carries the shop’s own name @phone', async ({ page }) => {
  const {
    SHOP_NAME_UK: uk,
    SHOP_NAME_EN: en,
    SHOP_NAME_RU: ru,
    SHOP_DESCRIPTION_UK: about,
  } = SHOP_NAMES;
  const expectName = async (path: string, name: string) => {
    await page.goto(path);
    await expect(page.getByRole('banner').getByRole('link', { name, exact: true })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toContainText(name);
    expect(await page.title()).toContain(name);
    await expect(page.locator('body')).not.toContainText(/© \d+ (Магазин|Shop)/);
  };

  await expectName('/', uk);
  expect(await page.title()).toBe(uk);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', about);
  const data = await page.locator('script[type="application/ld+json"]').allTextContents();
  const named = data.map((text) => JSON.parse(text) as { '@type': string; name?: string });
  for (const type of ['Organization', 'WebSite']) {
    expect(named.find((entry) => entry['@type'] === type)?.name).toBe(uk);
  }

  await page.goto('/catalog');
  await page.getByRole('main').locator('a[href*="/product/"]').first().click();
  await expect(page).toHaveURL(/\/product\//);
  const product = new URL(page.url()).pathname;
  for (const path of [product, '/reset-password', '/verify-email', '/no-such-page']) {
    await expectName(path, uk);
  }
  await expectName('/en', en);
  await expectName('/en/reset-password', en);
  await expectName('/ru', ru);
  await page.goto('/en');
  // Not set in English: the neutral text, not the Ukrainian one.
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /^An online/);
});
