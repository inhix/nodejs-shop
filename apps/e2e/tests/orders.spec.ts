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
  // Pressing the filter already on asks again; the list does not wait forever (#430 P5).
  await page.getByRole('button', { name: 'Усі', exact: true }).click();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  // A mistyped code stays in its field, to be corrected (#430 P11). The page has two such fields,
  // one for each screen width.
  const code = page.getByLabel('Маєте промокод?').filter({ visible: true });
  await code.fill('NOSUCHCODE');
  await page.getByRole('button', { name: 'Застосувати' }).click();
  await expect(page.getByText('Такого промокоду немає').filter({ visible: true })).toBeVisible();
  await expect(code).toHaveValue('NOSUCHCODE');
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
