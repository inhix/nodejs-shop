import { randomBytes } from 'node:crypto';

import { runSql } from '../stack/containers.js';
import { CONTAINERS } from '../stack/stack-config.js';
import {
  addToCart,
  checkAccessibility,
  emailText,
  expect,
  fillCheckout,
  hydrated,
  linkIn,
  newCustomer,
  placeOrder,
  signIn,
  stack,
  test,
  uniqueEmail,
  uniquePhone,
} from './shop.js';

test('a customer registers, signs out, signs back in and finds the order in the account', async ({
  page,
}, testInfo) => {
  const email = uniqueEmail();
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

test("checkout remembers the branch of the customer's last order (#753)", async ({
  page,
}, testInfo) => {
  const customer = await newCustomer();
  await page.goto('/login');
  await signIn(page, customer);
  await expect(page).toHaveURL(/\/account$/);
  const placed = page.getByRole('heading', { name: /Замовлення №\d+/ });
  const city = page.getByRole('combobox', { name: 'Місто' });

  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { phone: uniquePhone() });
  await placeOrder(page, /Оплата при отриманні/);
  await expect(placed).toBeVisible();

  // The next order needs no search.
  await addToCart(page, stack().products.hat);
  await page.goto('/checkout');
  const other = page.getByRole('button', { name: 'Вибрати інше відділення' });
  await hydrated(other);
  await expect(page.getByText('Вибрано: Відділення №1')).toBeVisible();
  await expect(city).toHaveCount(0);
  await checkAccessibility(page, testInfo, '/checkout with the last branch');
  await page.getByLabel('Телефон').fill(uniquePhone());
  await placeOrder(page, /Оплата при отриманні/);
  await expect(placed).toBeVisible();

  // Another branch: the city stays, the branch is chosen anew.
  await addToCart(page, stack().products.hat);
  await page.goto('/checkout');
  await hydrated(other);
  await other.click();
  await expect(city).toBeFocused();
  await expect(city).toHaveValue('Тестоград');
  await expect(page.getByRole('radio', { name: /Поштомат №20001/ })).toBeVisible();

  // One more in the cart, from another tab: new prices load the page again, and nothing else moves.
  const tab = await page.context().newPage();
  await addToCart(tab, stack().products.hat);
  await tab.close();
  const branch = page.getByRole('radio', { name: /Відділення №1/ });
  await branch.check();
  await page.getByLabel('Телефон').fill(uniquePhone());
  await placeOrder(page, /Оплата при отриманні/);
  await expect(page.getByText(/^Сума змінилася/)).toBeVisible();
  await expect(branch).toBeChecked();
  await expect(city).not.toBeFocused();

  // Had the last order gone to a locker, paying on delivery would drop it and say why.
  runSql(
    CONTAINERS.postgres,
    `UPDATE orders SET pickup_point_id = '0193b6d0-0000-7000-8000-00000000b002' WHERE customer_email = '${customer.email}';`,
  );
  await page.goto('/checkout');
  await hydrated(other);
  await expect(page.getByText('Вибрано: Поштомат №20001')).toBeVisible();
  await page.getByRole('radio', { name: /Оплата при отриманні/ }).check();
  await expect(page.getByText(/тож виберіть відділення/)).toBeVisible();
  await expect(page.getByText('Вибрано: Поштомат №20001')).toHaveCount(0);
  await expect(page.getByRole('radio', { name: /Оплата при отриманні/ })).toBeChecked();
  await page.getByRole('radio', { name: /Відділення №1/ }).check();
  await checkAccessibility(page, testInfo, '/checkout after the locker was dropped');
  await page.getByLabel('Телефон').fill(uniquePhone());
  await page.getByRole('button', { name: 'Підтвердити замовлення' }).click();
  await expect(placed).toBeVisible();
});

test('a customer saves their details, and checkout fills them in @phone', async ({
  page,
}, testInfo) => {
  await page.goto('/register');
  const register = page.getByRole('button', { name: 'Зареєструватися' });
  await hydrated(register);
  await page.getByLabel("Ім'я").fill('Олена');
  await page.getByLabel('Прізвище').fill('Коваль');
  await page.getByLabel('Електронна пошта').fill(uniqueEmail());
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
  const email = uniqueEmail();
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

  // The link the worker emailed, opened in a browser that is signed out.
  const link = linkIn(await emailText(email, 'Підтвердіть'), /^\/verify-email$/);
  await context.clearCookies();

  await page.goto(link);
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
  const email = uniqueEmail();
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

test("a guest's cart is still there after signing in, with what the account's had (#582)", async ({
  page,
  browser,
}) => {
  const customer = await newCustomer();
  // The account's own cart, filled on another device.
  const elsewhere = await browser.newContext();
  try {
    const other = await elsewhere.newPage();
    await other.goto('/login');
    await signIn(other, customer);
    await expect(other).toHaveURL(/\/account$/);
    await addToCart(other, stack().products.sneakers);
  } finally {
    await elsewhere.close();
  }

  await addToCart(page, stack().products.hat);
  await page.goto('/login');
  await signIn(page, customer);
  await expect(page).toHaveURL(/\/account$/);

  await page.goto('/cart');
  const lines = page.getByRole('list', { name: 'Товари в кошику' });
  await expect(lines.getByRole('link', { name: 'Шапка' }).first()).toBeVisible();
  await expect(lines.getByRole('link', { name: 'Кеди' }).first()).toBeVisible();
  await expect(page.getByText('1 599,00 ₴').first()).toBeVisible();
});

test('a forgotten password is changed through the emailed link, which works once (#582)', async ({
  page,
}) => {
  const customer = await newCustomer();
  await page.goto('/login');
  await page.getByRole('link', { name: 'Забули пароль?' }).click();
  const send = page.getByRole('button', { name: 'Надіслати посилання' });
  await hydrated(send);
  await page.getByLabel('Електронна пошта').fill(customer.email);
  await send.click();
  await expect(page.getByText(/ми надіслали посилання/)).toBeVisible();

  const link = linkIn(await emailText(customer.email, 'Відновлення пароля'), /^\/reset-password$/);
  const setPassword = async (password: string) => {
    await page.goto('about:blank');
    await page.goto(link);
    await page.getByLabel('Новий пароль', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Зберегти пароль' }).click();
  };
  const changed = { ...customer, password: randomBytes(12).toString('base64url') };
  await setPassword(changed.password);
  await expect(page.getByText('Пароль змінено. Увійдіть з новим паролем.')).toBeVisible();

  await signIn(page, customer);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  await signIn(page, changed);
  await expect(page).toHaveURL(/\/account$/);

  await setPassword(randomBytes(12).toString('base64url'));
  await expect(page.getByRole('button', { name: 'Надіслати посилання' })).toBeVisible();
});
