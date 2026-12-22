import { randomBytes } from 'node:crypto';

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

test('a customer registers, signs out, signs back in and finds the order in the account', async ({
  page,
}, testInfo) => {
  const email = `e2e-${randomBytes(4).toString('hex')}@example.com`;
  const password = `e2e ${randomBytes(9).toString('base64url')}`;

  await page.goto('/register');
  const register = page.getByRole('button', { name: 'Зареєструватися' });
  await hydrated(register);
  await page.getByLabel("Ім'я").fill('Олена');
  await page.getByLabel('Прізвище').fill('Коваль');
  await page.getByLabel('Електронна пошта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await register.click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText('Вітаємо, Олена!')).toBeVisible();
  await checkAccessibility(page, testInfo, '/account');

  await page.getByRole('main').getByRole('button', { name: 'Вийти' }).click();
  await expect(page.getByRole('link', { name: 'Увійти' })).toBeVisible();

  await page.goto('/login');
  const signIn = page.getByRole('main').getByRole('button', { name: 'Увійти' });
  await hydrated(signIn);
  await page.getByLabel('Електронна пошта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await signIn.click();
  await expect(page).toHaveURL(/\/account$/);

  // Signed in, checkout knows the name and email; only the phone and the point are asked.
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { phone: uniquePhone() });
  await expect(page.getByLabel('Електронна пошта')).toHaveValue(email);
  await placeOrder(page, /Оплата при отриманні/);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(/Замовлення №\d+/);
  const number = (await heading.textContent())?.match(/№(\d+)/)?.[1] ?? 'missing';

  await page.goto('/account/orders');
  await expect(page.getByRole('link', { name: new RegExp(`Замовлення №${number}`) })).toBeVisible();
  await checkAccessibility(page, testInfo, '/account/orders');
});
