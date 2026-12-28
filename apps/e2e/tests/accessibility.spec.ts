import {
  addToCart,
  checkAccessibility,
  expect,
  fillCheckout,
  placeOrder,
  stack,
  test,
  uniquePhone,
} from './shop.js';

test('the public pages', async ({ page }, testInfo) => {
  const { products } = stack();
  for (const path of [
    '/',
    '/catalog',
    '/catalog/vzuttia',
    '/sale',
    `/product/${products.sneakers}`,
    '/offer',
    '/login',
    '/register',
    '/en',
    '/ru',
    '/ru/privacy',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await checkAccessibility(page, testInfo, path);
  }
});

test('the cart, checkout and an order', async ({ page }, testInfo) => {
  await addToCart(page, stack().products.hat);
  await page.goto('/cart');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Кошик');
  await checkAccessibility(page, testInfo, '/cart');

  await fillCheckout(page, {
    lastName: 'Коваль',
    firstName: 'Олена',
    email: 'olena@example.com',
    phone: uniquePhone(),
  });
  await checkAccessibility(page, testInfo, '/checkout');

  await placeOrder(page, /Оплата при отриманні/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Замовлення №\d+/);
  await checkAccessibility(page, testInfo, '/orders/[id]');
});
