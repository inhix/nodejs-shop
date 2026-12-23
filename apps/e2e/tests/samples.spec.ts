import {
  addToCart,
  checkAccessibility,
  expect,
  fillCheckout,
  hydrated,
  placeOrder,
  stack,
  test,
  uniquePhone,
} from './shop.js';
import type { Page, TestInfo } from '@playwright/test';

const guest = { lastName: 'Коваль', firstName: 'Олена', email: 'olena@example.com' };

/** Adds a sample of the seeded fabric (25 ₴, ADR 0034) from its page. */
async function orderSample(page: Page, testInfo?: TestInfo): Promise<void> {
  await page.goto(`/product/${stack().products.fabric}`);
  const button = page.getByRole('button', { name: 'Замовити зразок 10×10 см — 25,00 ₴' });
  await hydrated(button);
  await expect(page.getByText(/Доставка зразка — за тарифами Нової Пошти/)).toBeVisible();
  await button.click();
  await expect(page.getByText('Зразок у кошику.')).toBeVisible();
  if (testInfo !== undefined) await checkAccessibility(page, testInfo, 'the sample button');
}

test('a guest orders a sample alone, by card only @phone', async ({ page }, testInfo) => {
  await orderSample(page, testInfo);

  await page.goto('/cart');
  const line = page.getByRole('listitem').filter({ hasText: 'Зразок: Тканина 01' });
  await expect(line).toContainText('10×10 см');
  await expect(line).toContainText('25,00 ₴');
  // Always one: it can only be removed.
  await expect(line.getByRole('button')).toHaveCount(1);
  await checkAccessibility(page, testInfo, 'the cart with a sample');

  await fillCheckout(page, { ...guest, phone: uniquePhone() });
  await expect(page.getByRole('radio', { name: /Оплата при отриманні/ })).toBeDisabled();
  await expect(page.getByText(/Недоступно для замовлення лише зі зразками/)).toBeVisible();
  await placeOrder(page, /Карткою онлайн — monobank/);
  await expect(page).toHaveURL(/127\.0\.0\.1:4119\/monobank\/pay\//);
  await expect(page.getByText('25.00 UAH')).toBeVisible();
});

test('a sample beside a length of the same colour: each removed alone, both by COD @phone', async ({
  page,
}) => {
  await addToCart(page, stack().products.fabric);
  await orderSample(page);

  await page.goto('/cart');
  const remove = page.getByRole('button', { name: 'Видалити з кошика: Зразок: Тканина 01' });
  await hydrated(remove);
  await remove.click();
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole('status', { name: 'Кількість' })).toHaveText('0,5 м');

  await orderSample(page);
  await fillCheckout(page, { ...guest, phone: uniquePhone() });
  await placeOrder(page, /Оплата при отриманні/);
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  const items = page.getByRole('region', { name: 'Товари' });
  await expect(items.getByText(/^Тканина 01.*0,5 м/)).toBeVisible();
  await expect(items.getByText(/^Зразок: Тканина 01/)).toBeVisible();
  await expect(items.getByText('275,00 ₴')).toBeVisible();
});

test('a product without samples offers none', async ({ page }) => {
  await page.goto(`/product/${stack().products.hat}`);
  await expect(page.getByRole('button', { name: 'Додати в кошик' })).toBeVisible();
  await expect(page.getByRole('button', { name: /зразок/i })).toHaveCount(0);
});
