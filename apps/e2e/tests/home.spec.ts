import { checkAccessibility, expect, test } from './shop.js';

test('the home page leads to the printing preview and the catalog @phone', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Тканини метражем і друк вашого малюнка',
  );
  await expect(page.getByRole('heading', { name: 'Новинки' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Друк на тканині' })).toBeAttached();
  const facts = page.getByRole('list', { name: 'Відріз, зразки й доставка' });
  await expect(facts.getByRole('listitem')).toHaveCount(3);
  await expect(facts).toContainText('25 ₴');
  await checkAccessibility(page, testInfo, `the home page (${testInfo.project.name})`);

  await page.getByRole('link', { name: 'Друк на тканині — скоро' }).click();
  await expect(page).toHaveURL(/#print$/);
  await expect(page.getByText('Скоро', { exact: true })).toBeInViewport();

  await page.getByRole('link', { name: 'Обрати тканину' }).click();
  await expect(page).toHaveURL(/\/catalog$/);
});

test('the home page lists the categories with counts and lowest prices @phone', async ({
  page,
}) => {
  await page.goto('/');
  const categories = page.getByRole('region', { name: 'Категорії' });
  const rows = categories.getByRole('listitem');
  // Fabric first; "Нитки" has no products, so it is not here.
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('24 тканини · від 500,00 ₴/м');
  await expect(rows.nth(1)).toContainText('2 товари · від 300,00 ₴');
  await categories.getByRole('link', { name: 'Тканини' }).click();
  await expect(page).toHaveURL(/\/catalog\/tkanyny$/);
  await expect(page.getByText('24 товари').first()).toBeAttached();
});

for (const [path, title, names] of [
  ['/', 'Популярні тканини', ['Батист 04', 'Батист 06', 'Батист 03', 'Батист 05']],
  ['/en', 'Popular fabrics', ['Batiste 04', 'Batiste 06', 'Batiste 03', 'Batiste 05']],
] as const) {
  test(`the home page shows ${title}, the most bought first @phone`, async ({ page }) => {
    await page.goto(path);
    const popular = page.getByRole('region', { name: title });
    await expect(popular.getByRole('listitem').getByRole('heading')).toHaveText([...names]);
    // One grid or the other, never both.
    await expect(page.getByText(/^(Більше тканин|More fabric)$/)).toHaveCount(0);
    await popular.getByRole('listitem').first().getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(names[0]);
  });
}
