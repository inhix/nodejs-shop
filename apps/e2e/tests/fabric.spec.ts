import {
  checkAccessibility,
  expect,
  fillCheckout,
  hydrated,
  placeOrder,
  stack,
  test,
  uniquePhone,
} from './shop.js';

/** Fabric sold by length (ADR 0032, #374): 500 ₴ per metre, cut from 0,5 м in 10 cm steps. */
test('a guest buys 1,3 м of fabric with cash on delivery @phone', async ({ page }, testInfo) => {
  const { products } = stack();
  await page.goto(`/product/${products.fabric}`);
  await expect(page.getByText('500,00 ₴/м').first()).toBeVisible();

  const length = page.getByLabel('Довжина');
  await hydrated(length);
  await expect(length).toHaveValue('0,5');
  await expect(page.getByText('0,5 м × 500,00 ₴/м')).toBeVisible();
  await expect(page.locator('form p[aria-live]')).toContainText('250,00 ₴');

  // A quick length, then − / + by 10 cm.
  const quick = page.getByRole('group', { name: 'Швидкий вибір довжини' });
  await quick.getByRole('button', { name: '1 м' }).click();
  await expect(length).toHaveValue('1');
  await expect(quick.getByRole('button', { name: '1 м' })).toHaveAttribute('aria-pressed', 'true');
  const longer = page.getByRole('button', { name: 'Збільшити довжину' });
  for (let step = 0; step < 3; step += 1) await longer.click();
  await expect(length).toHaveValue('1,3');
  await expect(page.getByText('1,3 м × 500,00 ₴/м')).toBeVisible();
  await expect(page.locator('form p[aria-live]')).toContainText('650,00 ₴');

  // Finer than 10 cm is not rounded: the rule says what fits and nothing is added.
  const add = page.getByRole('button', { name: 'Додати в кошик' });
  await length.fill('1,35');
  await expect(length).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Від 0,5 м, кроком 10 см')).toBeVisible();
  await expect(add).toBeDisabled();
  await length.fill('1.3');
  await checkAccessibility(page, testInfo, 'the length picker');
  await add.click();
  await expect(page.getByText('Додано в кошик')).toBeVisible();

  // The cart counts the length in metres and moves it by 10 cm.
  await page.goto('/cart');
  const quantity = page.getByRole('status', { name: 'Кількість' });
  await expect(quantity).toHaveText('1,3 м');
  await expect(page.getByText('500,00 ₴ за м')).toBeVisible();
  const increase = page.getByRole('button', { name: /Збільшити кількість/ });
  await hydrated(increase);
  await increase.click();
  await expect(quantity).toHaveText('1,4 м');
  await expect(page.getByText('700,00 ₴').first()).toBeVisible();
  await page.getByRole('button', { name: /Зменшити кількість/ }).click();
  await expect(quantity).toHaveText('1,3 м');
  // The line's buttons are dimmed while a change is saved: check once they are back.
  await expect(page.getByRole('button', { name: /Видалити з кошика/ })).toBeEnabled();
  await checkAccessibility(page, testInfo, 'the cart with fabric');

  await fillCheckout(page, {
    lastName: 'Коваль',
    firstName: 'Олена',
    email: 'olena@example.com',
    phone: uniquePhone(),
  });
  await expect(page.getByText(/1,3 м/).first()).toBeVisible();
  const note = page.getByLabel('Коментар до замовлення');
  await expect(note).toBeHidden();
  await page.getByText('Додати коментар до замовлення').click();
  await note.fill('Одним шматком, будь ласка.');
  await checkAccessibility(page, testInfo, 'checkout with a note');
  await placeOrder(page, /Оплата при отриманні/);

  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/Тканина 01.*1,3 м/).first()).toBeVisible();
  await expect(page.getByText('650,00 ₴').first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ваш коментар' })).toContainText(
    'Одним шматком, будь ласка.',
  );
});
