import { checkAccessibility, expect, hydrated, test } from './shop.js';

/** A query value, with an empty field counting as not set. */
function param(url: URL, name: string): string | null {
  const value = url.searchParams.get(name);
  return value === '' ? null : value;
}

test('filters, a chip that removes one, and the sort on the catalog', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the sidebar is for wide screens');
  await page.goto('/catalog');
  const sidebar = page.getByRole('complementary');
  const minPrice = sidebar.getByLabel('Ціна від, грн');
  await hydrated(minPrice);
  // With JavaScript the filters apply as they change (#381): a price on Enter.
  await expect(sidebar.getByRole('button', { name: 'Застосувати' })).toBeHidden();
  await minPrice.fill('1000');
  await minPrice.press('Enter');

  // A GET form also sends the empty fields; the page reads them as not set.
  await expect(page).toHaveURL(
    (url) => url.pathname === '/catalog' && param(url, 'minPrice') === '1000',
  );
  const chip = page.getByRole('link', { name: 'від 1 000 ₴, прибрати' });
  await expect(chip).toBeVisible();
  await expect(page.getByRole('link', { name: /Кеди/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Шапка/ })).toHaveCount(0);
  await checkAccessibility(page, testInfo, 'the filtered catalog');

  const sort = page.getByRole('button', { name: 'Сортування: Спочатку нові' });
  await hydrated(sort);
  await sort.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Спочатку нові' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await checkAccessibility(page, testInfo, 'the sort menu');
  await menu.getByRole('menuitem', { name: 'Спочатку дешевші' }).click();
  await expect(page).toHaveURL(
    (url) => param(url, 'minPrice') === '1000' && param(url, 'sort') === 'price_asc',
  );
  await expect(page.getByRole('button', { name: 'Сортування: Спочатку дешевші' })).toBeVisible();

  await page.getByRole('link', { name: 'від 1 000 ₴, прибрати' }).click();
  await expect(page).toHaveURL(
    (url) => param(url, 'minPrice') === null && param(url, 'sort') === 'price_asc',
  );
  await expect(page.getByRole('link', { name: /Шапка/ })).toBeVisible();
});

test('on the phone the filters open as a sheet and apply together @phone', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the sheet is for narrow screens');
  await page.goto('/catalog');
  const open = page.getByRole('button', { name: 'Фільтри' });
  await hydrated(open);
  await open.click();

  const sheet = page.getByRole('dialog', { name: 'Фільтри' });
  await expect(sheet.getByRole('group', { name: 'Наявність' })).toBeVisible();
  // The categories are in the phone menu, not in the filter sheet (#381).
  await expect(sheet.getByRole('link', { name: 'Взуття' })).toHaveCount(0);
  await checkAccessibility(page, testInfo, 'the filter sheet');
  await sheet.getByLabel('Лише в наявності').check();
  // Applied at once; the sheet stays open and its button shows the new total (#381).
  await expect(page).toHaveURL((url) => param(url, 'inStock') === 'true');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: /^Показати \d+ товар/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('button', { name: 'Фільтри · 1' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'В наявності, прибрати' })).toBeVisible();

  const sort = page.getByRole('button', { name: 'Сортування: Спочатку нові' });
  await hydrated(sort);
  await sort.click();
  await page.getByRole('menuitem', { name: 'Спочатку дорожчі' }).click();
  await expect(page).toHaveURL(
    (url) => param(url, 'inStock') === 'true' && param(url, 'sort') === 'price_desc',
  );
});

test('a sold-out product is easy to see in lists, and read out after its name (#777) @phone', async ({
  page,
}, testInfo) => {
  await page.goto('/catalog/tkanyny?color=blue');
  const main = page.getByRole('main');
  // The words on the photo are for the eyes only: a link's name must have them once, at the end.
  const soldOut = main.getByRole('link', { name: /^Тканина \d+.*₴\/м\s*Немає в наявності$/ });
  await expect(soldOut.first()).toBeVisible();
  const band = main.locator('[aria-hidden="true"]', { hasText: 'Немає в наявності' });
  await expect(band).toHaveCount(await soldOut.count());
  await expect(band.first()).toBeVisible();
  await checkAccessibility(page, testInfo, 'the catalog with sold-out products');

  // Only what can be bought: no band anywhere.
  await page.goto('/catalog/tkanyny?inStock=true');
  await expect(main.getByRole('link', { name: /^Тканина 01/ })).toBeVisible();
  await expect(band).toHaveCount(0);

  await page.goto('/');
  // "Новинки" starts with what can be bought (#779).
  const newest = page.getByRole('region', { name: 'Новинки' });
  await expect(newest.getByRole('link', { name: /^Сатин 24/ })).toBeVisible();
  await expect(newest.getByText('Немає в наявності')).toHaveCount(0);
  // The strip scrolls sideways on a phone; the page itself must not.
  const tooWide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(tooWide).toBe(0);
});

test('what is sold out comes after everything in stock (#779)', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one width is enough for the order');
  for (const sort of ['newest', 'price_asc', 'price_desc']) {
    await page.goto(`/catalog/tkanyny?sort=${sort}`);
    const cards = page
      .getByRole('main')
      .getByRole('listitem')
      .filter({ has: page.locator('h2') });
    await expect(cards).toHaveCount(24);
    const soldOut = (await cards.allTextContents()).map((text) =>
      text.includes('Немає в наявності'),
    );
    // Тканина 01, four popular ones and the six newest can be bought.
    expect(soldOut).toEqual([...Array<boolean>(11).fill(false), ...Array<boolean>(13).fill(true)]);
  }
});

test('"Показати ще" adds the next page and moves the focus to it', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one width is enough for the list');
  await page.goto('/catalog');
  const products = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.locator('h2') });
  await expect(products).toHaveCount(24);

  const more = page.getByRole('link', { name: 'Показати ще' });
  await hydrated(more);
  await more.scrollIntoViewIfNeeded();
  const scrolled = await page.evaluate(() => window.scrollY);
  await more.click();

  await expect(products).toHaveCount(26);
  await expect(products.nth(24).getByRole('link')).toBeFocused();
  // The view stays where it was (owner, #360): no jump to the focused product.
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await expect(page.getByRole('status').filter({ hasText: 'Показано 26 товарів' })).toBeAttached();
  await expect(more).toHaveCount(0);
  await expect(page).toHaveURL(/\/catalog$/);
  await checkAccessibility(page, testInfo, 'the catalog after "Показати ще"');
});
