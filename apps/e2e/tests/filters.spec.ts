import { checkAccessibility, expect, hydrated, stack, test } from './shop.js';

/**
 * Fabric details and filters (ADR 0033, #381). The 24 seeded fabrics cycle through compositions,
 * widths, densities, patterns and colours (apps/e2e/stack/seed.ts): 5 are 100% linen (02, 07,
 * 12, 17, 22), 3 are blue (02, 10, 18), and only "Тканина 02" is both.
 */
test('the catalog filters fabric by composition and colour, with counts and totals', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the sidebar is for wide screens');
  // The fabric filters only on a listing of fabric alone (owner, #381): not with the shoes.
  await page.goto('/catalog');
  await expect(
    page.getByRole('complementary').getByRole('group', { name: 'Наявність' }),
  ).toBeVisible();
  await expect(page.getByRole('complementary').getByRole('group', { name: 'Склад' })).toHaveCount(
    0,
  );

  await page.goto('/catalog/tkanyny');
  await expect(page.getByText('24 товари', { exact: true })).toBeVisible();
  const sidebar = page.getByRole('complementary');
  const composition = sidebar.getByRole('group', { name: 'Склад' });
  await expect(composition.getByRole('listitem').filter({ hasText: 'Льон' })).toContainText('5');

  // Each tick applies at once, on the same page and where the customer is (owner, #381).
  const linen = composition.getByLabel('Льон');
  await hydrated(linen);
  await page.evaluate(() => {
    (window as unknown as { samePage: boolean }).samePage = true;
    // Within what the shortest result (one product) can scroll.
    window.scrollTo(0, 100);
  });
  await linen.check();
  await expect(page).toHaveURL((url) => url.searchParams.getAll('fibre').join() === 'linen');
  await expect(page.getByText('5 товарів', { exact: true })).toBeVisible();
  await sidebar.getByTitle(/^Синій/).click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.getAll('fibre').join() === 'linen' &&
      url.searchParams.getAll('color').join() === 'blue',
  );
  await expect(page.getByText('1 товар', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => [
      (window as unknown as { samePage?: boolean }).samePage,
      window.scrollY,
    ]),
  ).toEqual([true, 100]);
  const card = page.getByRole('link', { name: /Тканина 02/ });
  await expect(card).toContainText('100% льон · 140 см');
  // A group's counts ignore its own ticks: the other blue fabrics' fibres are still offered
  // (10 is mixed, 18 viscose), while cotton, with no blue fabric, is left out.
  await expect(composition.getByRole('listitem').filter({ hasText: 'Віскоза' })).toContainText('1');
  await expect(composition.getByRole('listitem').filter({ hasText: 'Змішані' })).toContainText('1');
  await expect(composition.getByRole('listitem').filter({ hasText: 'Бавовна' })).toHaveCount(0);
  await checkAccessibility(page, testInfo, 'the catalog filtered by fibre and colour');

  await page.getByRole('link', { name: 'Льон, прибрати' }).click();
  await expect(page).toHaveURL((url) => !url.searchParams.has('fibre'));
  await expect(page.getByText('3 товари', { exact: true })).toBeVisible();
  await expect(page.getByText('Показано 3 із 3')).toBeVisible();
});

test('the price fields follow the address, also the one that keeps the focus (#579)', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the sidebar is for wide screens');
  await page.goto('/catalog');
  const min = page.getByRole('complementary').getByLabel('Ціна від, грн');
  const max = page.getByRole('complementary').getByLabel('Ціна до, грн');
  await hydrated(min);
  await min.fill('900');
  await min.press('Enter');
  await expect(page).toHaveURL((url) => url.searchParams.get('minPrice') === '900');
  // The wrong way round: the page takes them as 100 to 900, and the fields say so.
  await max.fill('100');
  await max.press('Enter');
  await expect(page).toHaveURL((url) => url.searchParams.get('maxPrice') === '100');
  await expect(min).toHaveValue('100');
  await expect(max).toHaveValue('900');

  await page.goBack();
  await expect(max).toHaveValue('');
  await expect(min).toHaveValue('900');
});

test('on the phone the filter sheet ticks a fibre and counts it @phone', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the sheet is for narrow screens');
  await page.goto('/catalog/tkanyny');
  const open = page.getByRole('button', { name: 'Фільтри' });
  await hydrated(open);
  await open.click();
  const sheet = page.getByRole('dialog', { name: 'Фільтри' });
  await sheet.getByRole('group', { name: 'Склад' }).getByLabel('Віскоза').check();
  await expect(page).toHaveURL((url) => url.searchParams.get('fibre') === 'viscose');
  await checkAccessibility(page, testInfo, 'the filter sheet with fabric filters');
  await sheet.getByRole('button', { name: 'Показати 5 товарів' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('button', { name: 'Фільтри · 1' })).toBeVisible();
  await expect(page.getByText('5 товарів', { exact: true })).toBeVisible();
});

test("the product page lists the fabric's details @phone", async ({ page }, testInfo) => {
  const { products } = stack();
  await page.goto(`/product/${products.fabric}`);
  const specs = page.getByRole('region', { name: 'Характеристики' });
  for (const [term, value] of [
    ['Склад', '100% бавовна'],
    ['Ширина', '150 см'],
    ['Щільність', '120 г/м²'],
    ['Візерунок', 'Однотонна'],
  ]) {
    await expect(specs.getByRole('term').filter({ hasText: term })).toBeVisible();
    await expect(specs.getByRole('definition').filter({ hasText: value })).toBeVisible();
  }
  await checkAccessibility(page, testInfo, 'the product details');
});
