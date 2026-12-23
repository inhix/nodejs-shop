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
