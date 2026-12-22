import { addToCart, expect, fillCheckout, placeOrder, stack, test, uniquePhone } from './shop.js';

const guest = { lastName: 'Коваль', firstName: 'Олена', email: 'olena@example.com' };

test('a guest orders with cash on delivery @phone', async ({ page }) => {
  const { products } = stack();
  await page.goto('/');
  await page.getByRole('link', { name: 'Взуття' }).first().click();
  await expect(page).toHaveURL(/\/catalog\/vzuttia$/);
  await page.getByRole('link', { name: /Кеди/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`/product/${products.sneakers}$`));

  await addToCart(page, products.sneakers);
  await fillCheckout(page, { ...guest, phone: uniquePhone() });
  await placeOrder(page, /Оплата при отриманні/);

  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Замовлення №\d+/);
  await expect(page.getByText('Прийнято, оплата при отриманні').first()).toBeVisible();
  await expect(page.getByText('1 299,00 ₴').first()).toBeVisible();
});

test('a guest pays by card, and the order page sees the bank confirm it', async ({ page }) => {
  const { products } = stack();
  await addToCart(page, products.hat);
  await fillCheckout(page, { ...guest, phone: uniquePhone() });
  await placeOrder(page, /Карткою онлайн — monobank/);

  // The fake monobank's page (development only, no money moves).
  await expect(page).toHaveURL(/127\.0\.0\.1:4119\/monobank\/pay\//);
  await expect(page.getByText('300.00 UAH')).toBeVisible();
  await page.getByRole('button', { name: 'success' }).click();

  // Back on the order page: it waits for the provider, which confirms by webhook (ADR 0019).
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}\?from=bank$/);
  await expect(page.getByText('Оплачено').first()).toBeVisible({ timeout: 30_000 });
});
