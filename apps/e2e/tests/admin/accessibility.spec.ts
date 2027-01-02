import { randomBytes } from 'node:crypto';

import type { Page, TestInfo } from '@playwright/test';

import { checkAccessibility, create, expect } from '../shop.js';
import { idOf, test } from './admin.js';

/** Opens each page, checks it is that page and not an error or a sign-in, then runs axe. */
async function checkPages(
  page: Page,
  testInfo: TestInfo,
  pages: Readonly<Record<string, string | RegExp>>,
): Promise<void> {
  for (const [path, heading] of Object.entries(pages)) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await checkAccessibility(page, testInfo, path);
  }
}

const orderPage = () => `/orders/${idOf('SELECT id FROM orders ORDER BY id LIMIT 1;')}`;
const productPage = () =>
  `/products/${idOf("SELECT product_id FROM product_variants WHERE sku = 'E2E-FAB-01';")}`;

test('every page', async ({ browser, administrator }, testInfo) => {
  // A new code each time: a retry must not find the first try's.
  const code = `E2E-${randomBytes(4).toString('hex').toUpperCase()}`;
  const discount = await create('/admin/discount-codes', {
    code,
    value: { kind: 'percent', percent: 10 },
  });
  const context = await browser.newContext({ storageState: administrator });
  await checkPages(await context.newPage(), testInfo, {
    '/': 'Огляд',
    '/attention': 'Потребують уваги',
    '/requests': 'Звернення',
    '/requests?state=done': 'Звернення',
    '/orders': 'Замовлення',
    '/orders?view=all': 'Замовлення',
    [orderPage()]: /^Замовлення №\d+$/,
    '/products': 'Товари',
    '/products/new': 'Новий товар',
    '/products/templates': 'Шаблони характеристик',
    [productPage()]: 'Тканина 01',
    '/categories': 'Категорії',
    '/categories/new': 'Нова категорія',
    [`/categories/${idOf("SELECT id FROM categories WHERE slug = 'tkanyny';")}`]: 'Тканини',
    '/waybills': 'Накладні',
    '/waybills?view=ready': 'Накладні',
    '/waybills/not-printed?problem=carrier_unavailable': 'Не вдалося надрукувати',
    '/discounts': 'Промокоди',
    '/discounts/new': 'Новий промокод',
    [`/discounts/${discount.id}`]: code,
    '/searches': 'Пошукові запити',
    '/reports': 'Звіти',
    '/users': 'Користувачі',
    [`/users/${idOf("SELECT id FROM users WHERE email = 'e2e-admin@shop.example';")}`]:
      'Адмін Тест',
    '/pages': 'Сторінки',
    '/pages/home': 'Головна',
    '/pages/contacts': 'Контакти',
    '/settings': 'Налаштування',
    '/security': 'Безпека',
    '/help': 'Довідка',
    '/help/orders': 'Замовлення',
  });
  await context.close();
});

test('the pages before signing in', async ({ page }, testInfo) => {
  await checkPages(page, testInfo, { '/login': 'Вхід' });
});

test('the main pages on a phone @phone', async ({ browser, staff, contextOptions }, testInfo) => {
  const context = await browser.newContext({ ...contextOptions, storageState: staff });
  const page = await context.newPage();
  await checkPages(page, testInfo, {
    '/': 'Огляд',
    '/orders': 'Замовлення',
    [orderPage()]: /^Замовлення №\d+$/,
    '/products': 'Товари',
    [productPage()]: 'Тканина 01',
  });
  await context.close();
});
