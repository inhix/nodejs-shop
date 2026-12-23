import { checkAccessibility, expect, hydrated, stack, test } from './shop.js';

/** The product page in E1 (#383): route, key facts, specs, folded description, similar items. */
test('the product page shows the route, key facts, a folded description and similar fabrics @phone', async ({
  page,
}, testInfo) => {
  const { products } = stack();
  await page.goto(`/product/${products.fabric}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Тканина 01');
  // The route ends before the product: its name is the heading.
  const route = page.getByRole('navigation', { name: 'Ви тут' });
  await expect(route.getByRole('link', { name: 'Тканини' })).toBeVisible();
  await expect(page.getByText('100% бавовна · 150 см · 120 г/м²')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Характеристики' })).toBeVisible();

  const description = page.getByRole('region', { name: 'Опис' });
  const more = description.getByRole('button', { name: 'Читати повністю' });
  await hydrated(more);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const last = description.getByText('Остання фраза довгого опису для тестів.');
  // Folded: the last paragraph is below the fold of the box.
  expect(
    await last.evaluate((element) => {
      const box = element.closest('[id]')?.getBoundingClientRect();
      return box !== undefined && element.getBoundingClientRect().top > box.bottom;
    }),
  ).toBe(true);
  await more.click();
  await expect(description.getByRole('button', { name: 'Згорнути' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(
    await last.evaluate((element) => {
      const box = element.closest('[id]')?.getBoundingClientRect();
      return box !== undefined && element.getBoundingClientRect().bottom <= box.bottom + 1;
    }),
  ).toBe(true);

  const similar = page.getByRole('region', { name: 'Схожі тканини' });
  const cards = similar.getByRole('listitem');
  await expect(cards.filter({ visible: true })).toHaveCount(4);
  await expect(similar.getByRole('link', { name: /Тканина 01/ })).toHaveCount(0);
  await checkAccessibility(page, testInfo, 'the product page');
});
