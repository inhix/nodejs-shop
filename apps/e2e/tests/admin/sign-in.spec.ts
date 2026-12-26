import { randomBytes } from 'node:crypto';

import { STOREFRONT } from '../../stack/stack-config.js';
import { checkAccessibility, expect, hydrated } from '../shop.js';
import { account, authenticatorCode, enterPassword, setUpSecondFactor, test } from './admin.js';

test('staff set up a second factor, and need it at the next sign-in', async ({
  page,
}, testInfo) => {
  const member = await account('staff');
  await enterPassword(page, member);
  await expect(page).toHaveURL(/\/second-factor\/set-up/);
  await checkAccessibility(page, testInfo, '/second-factor/set-up');
  const key = await setUpSecondFactor(page, member.password);
  await page.getByRole('button', { name: 'Вийти' }).click();
  await expect(page).toHaveURL(/\/login/);

  await enterPassword(page, member, '/orders');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Код підтвердження');
  await checkAccessibility(page, testInfo, '/second-factor');
  // The password alone opens nothing.
  const other = await page.context().newPage();
  await other.goto('/products');
  await expect(other.getByRole('heading', { level: 1 })).toHaveText('Код підтвердження');
  // The code leads to the page asked for before signing in.
  await page.getByLabel('Код із застосунку').fill(authenticatorCode(key, { ahead: 1 }));
  await page.getByRole('button', { name: 'Підтвердити' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Замовлення');
});

test('staff change their password in the shop only after their code (#593)', async ({
  page,
  browser,
}, testInfo) => {
  const member = await account('staff');
  await enterPassword(page, member);
  const key = await setUpSecondFactor(page, member.password);

  const shopping = await browser.newContext({ baseURL: STOREFRONT, locale: 'uk-UA' });
  const shop = await shopping.newPage();
  await shop.goto('/login?next=/account/devices');
  const signIn = shop.getByRole('main').getByRole('button', { name: 'Увійти' });
  await hydrated(signIn);
  await shop.getByLabel('Електронна пошта').fill(member.email);
  await shop.getByLabel('Пароль', { exact: true }).fill(member.password);
  await signIn.click();
  const code = shop.getByLabel('Код підтвердження');
  await expect(code).toBeVisible();
  await expect(shop.getByRole('button', { name: 'Вийти на всіх інших' })).toHaveCount(0);

  await shop.goto('/account/password');
  await expect(shop.getByLabel('Поточний пароль')).toHaveCount(0);
  await checkAccessibility(shop, testInfo, '/account/password (staff code)');
  const confirm = shop.getByRole('button', { name: 'Підтвердити' });
  await hydrated(confirm);
  await code.fill('000000');
  await confirm.click();
  await expect(shop.getByText('Код неправильний або вже не діє.')).toBeVisible();
  await code.fill(authenticatorCode(key, { ahead: 1 }));
  await confirm.click();

  await shop.getByLabel('Поточний пароль').fill(member.password);
  await shop
    .getByLabel('Новий пароль', { exact: true })
    .fill(randomBytes(12).toString('base64url'));
  await shop.getByRole('button', { name: 'Змінити пароль' }).click();
  await expect(shop.getByText('Пароль змінено.')).toBeVisible();
  // The admin's session ended with the old password.
  await page.goto('/orders');
  await expect(page).toHaveURL(/\/login/);
  await shopping.close();
});

test("a customer's account is refused", async ({ page }, testInfo) => {
  await enterPassword(page, await account('customer'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Немає доступу');
  await checkAccessibility(page, testInfo, '/no-access');
  await page.goto('/orders');
  await expect(page).toHaveURL(/\/login/);
});

test('staff who are not administrators see no users and no reports', async ({ browser, staff }) => {
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto('/');
  const sections = page.getByRole('navigation', { name: 'Розділи' });
  await expect(sections.getByRole('link', { name: 'Замовлення' })).toBeVisible();
  await expect(sections.getByRole('link', { name: 'Користувачі' })).toHaveCount(0);
  await expect(sections.getByRole('link', { name: 'Звіти' })).toHaveCount(0);
  for (const path of ['/users', '/reports']) {
    await page.goto(path);
    await expect(page.getByText('Цей розділ доступний лише адміністраторам.')).toBeVisible();
  }
  await context.close();
});
