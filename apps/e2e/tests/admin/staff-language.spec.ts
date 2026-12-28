import { runSql } from '../../stack/containers.js';
import { ADMIN, CONTAINERS } from '../../stack/stack-config.js';
import { checkAccessibility, expect, hydrated } from '../shop.js';
import { account, enterPassword, setUpSecondFactor, test } from './admin.js';

test('a staff member works in Russian, here and on their next device (#729)', async ({
  page,
  browser,
}, testInfo) => {
  const member = await account('admin');
  await enterPassword(page, member);
  await setUpSecondFactor(page, member.password);
  await page.goto('/products');
  const search = page.getByRole('searchbox', { name: 'Пошук' });
  const russian = page.getByRole('button', { name: 'Русский' });
  await hydrated(russian);
  await search.fill('льон');
  await russian.click();

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Товары');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page).toHaveTitle(/Админ-панель/);
  // The page changed in place: what was typed is still there.
  await expect(page.getByRole('searchbox', { name: 'Поиск' })).toHaveValue('льон');
  for (const path of [
    '/',
    '/orders',
    '/products',
    '/reports',
    '/settings',
    '/pages/home',
    '/help',
    '/help/orders',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('button', { name: 'Українська', exact: true })).toBeVisible();
    await checkAccessibility(page, testInfo, `${path} in Russian`);
  }
  const { email } = member;
  await expect
    .poll(() => runSql(CONTAINERS.postgres, `SELECT locale FROM users WHERE email = '${email}';`))
    .toContain('ru');

  // Another device asks for the password in Ukrainian: only then is it known whose it is.
  const context = await browser.newContext({ baseURL: ADMIN, locale: 'uk-UA' });
  const other = await context.newPage();
  await enterPassword(other, member);
  await expect(other.getByRole('heading', { level: 1 })).toHaveText('Код подтверждения');
  await context.close();

  // Signing out keeps the language, so the sign-in page has it too.
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Вход');
});
