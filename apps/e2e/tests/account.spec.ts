import { createHash, randomBytes } from 'node:crypto';

import { runSql } from '../stack/containers.js';
import { CONTAINERS } from '../stack/stack-config.js';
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
  const password = randomBytes(12).toString('base64url');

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

test('a customer saves their details, and checkout fills them in @phone', async ({
  page,
}, testInfo) => {
  await page.goto('/register');
  const register = page.getByRole('button', { name: 'Зареєструватися' });
  await hydrated(register);
  await page.getByLabel("Ім'я").fill('Олена');
  await page.getByLabel('Прізвище').fill('Коваль');
  await page
    .getByLabel('Електронна пошта')
    .fill(`e2e-${randomBytes(4).toString('hex')}@example.com`);
  await page.getByLabel('Пароль', { exact: true }).fill(randomBytes(12).toString('base64url'));
  await register.click();
  await expect(page).toHaveURL(/\/account$/);

  await page.getByRole('link', { name: 'Особисті дані' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Особисті дані');
  const save = page.getByRole('button', { name: 'Зберегти' });
  const phone = page.getByLabel('Телефон');
  await hydrated(save);
  await expect(page.getByLabel('Прізвище')).toHaveValue('Коваль');
  await expect(phone).toHaveValue('');

  // A landline: refused at its field, and nothing typed is lost.
  await page.getByLabel("Ім'я", { exact: true }).fill('Марія');
  await page.getByLabel('По батькові').fill('Іванівна');
  await phone.fill('044 123 45 67');
  await save.click();
  await expect(page.getByText('Український мобільний номер')).toBeVisible();
  await expect(phone).toHaveValue('44 123 45 67');
  await expect(page.getByLabel("Ім'я", { exact: true })).toHaveValue('Марія');
  await checkAccessibility(page, testInfo, '/account/profile with an error');

  // The code is fixed before the field (#405): a pasted one is not repeated.
  await expect(phone).toHaveAccessibleDescription(/\+380/);
  // Grouped while it is typed, and a digit corrected in the middle keeps the caret there.
  await phone.fill('');
  await phone.pressSequentially('0501934567');
  await expect(phone).toHaveValue('50 193 45 67');
  for (let i = 0; i < 6; i += 1) await phone.press('ArrowLeft');
  await phone.press('Backspace');
  await phone.press('Backspace');
  await phone.pressSequentially('23');
  await expect(phone).toHaveValue('50 123 45 67');
  await phone.fill('+380501234567');
  await expect(phone).toHaveValue('50 123 45 67');
  await save.click();
  await expect(page.getByText('Дані збережено.')).toBeVisible();
  await expect(phone).toHaveValue('50 123 45 67');
  await page.getByRole('link', { name: 'Огляд' }).click();
  await expect(page.getByText('Вітаємо, Марія!')).toBeVisible();

  await addToCart(page, stack().products.hat);
  await page.goto('/checkout');
  await expect(page.getByLabel('Прізвище')).toHaveValue('Коваль');
  await expect(page.getByLabel("Ім'я", { exact: true })).toHaveValue('Марія');
  await expect(page.getByLabel('По батькові')).toHaveValue('Іванівна');
  await expect(page.getByLabel('Телефон')).toHaveValue('50 123 45 67');

  // Emptied, the phone is removed and asked for again.
  await page.goto('/account/profile');
  await hydrated(save);
  await phone.fill('');
  await save.click();
  await expect(page.getByText('Дані збережено.')).toBeVisible();
  await page.goto('/checkout');
  await expect(page.getByLabel('Телефон')).toHaveValue('');
  await expect(page.getByLabel('По батькові')).toHaveValue('Іванівна');
});

test('a confirmation link opened signed out asks to sign in, then confirms (#476)', async ({
  page,
  context,
}, testInfo) => {
  const email = `e2e-${randomBytes(4).toString('hex')}@example.com`;
  const password = randomBytes(12).toString('base64url');
  await page.goto('/register');
  const register = page.getByRole('button', { name: 'Зареєструватися' });
  await hydrated(register);
  await page.getByLabel("Ім'я").fill('Олена');
  await page.getByLabel('Прізвище').fill('Коваль');
  await page.getByLabel('Електронна пошта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await register.click();
  await expect(page.getByText(/Підтвердіть пошту/)).toBeVisible();

  // The stack sends no email: the link's token is put where the email job would store it.
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  runSql(
    CONTAINERS.postgres,
    `UPDATE users SET email_verification_token_hash = '${hash}',
       email_verification_expires_at = now() + interval '1 hour' WHERE email = '${email}';`,
  );
  await context.clearCookies();

  await page.goto(`/verify-email#token=${token}`);
  await expect(page.getByText(/Увійдіть, щоб підтвердити пошту/)).toBeVisible();
  await expect(page).toHaveURL(/\/verify-email$/);
  await checkAccessibility(page, testInfo, '/verify-email');
  await page.getByRole('main').getByRole('link', { name: 'Увійти' }).click();

  const signIn = page.getByRole('main').getByRole('button', { name: 'Увійти' });
  await hydrated(signIn);
  await page.getByLabel('Електронна пошта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await signIn.click();

  await expect(page.getByText('Пошту підтверджено. Дякуємо!')).toBeVisible();
  await page.getByRole('link', { name: 'Перейти до кабінету' }).click();
  await expect(page.getByText('Вітаємо, Олена!')).toBeVisible();
  await expect(page.getByText(/Підтвердіть пошту/)).toBeHidden();
});

test('a session ended during checkout asks to sign in again, and the cart is there (#430)', async ({
  page,
}, testInfo) => {
  const email = `e2e-${randomBytes(4).toString('hex')}@example.com`;
  const password = randomBytes(12).toString('base64url');
  await page.goto('/register');
  const register = page.getByRole('button', { name: 'Зареєструватися' });
  await hydrated(register);
  await page.getByLabel("Ім'я").fill('Олена');
  await page.getByLabel('Прізвище').fill('Коваль');
  await page.getByLabel('Електронна пошта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await register.click();
  await expect(page).toHaveURL(/\/account$/);
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { phone: uniquePhone() });

  // Ended elsewhere, as "Вийти на всіх пристроях" or a password change does.
  runSql(
    CONTAINERS.postgres,
    `DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = '${email}');`,
  );
  await placeOrder(page, /Оплата при отриманні/);

  await expect(page.getByText(/Ваш сеанс завершився/)).toBeVisible();
  await checkAccessibility(page, testInfo, '/checkout after the session ended');
  await page.getByRole('main').getByRole('link', { name: 'Увійти' }).click();
  const signIn = page.getByRole('main').getByRole('button', { name: 'Увійти' });
  await hydrated(signIn);
  await page.getByLabel('Електронна пошта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await signIn.click();

  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByRole('button', { name: 'Підтвердити замовлення' })).toBeVisible();
});
