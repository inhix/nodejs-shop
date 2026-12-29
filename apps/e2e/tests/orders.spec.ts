import { randomBytes } from 'node:crypto';

import type { Page } from '@playwright/test';

import { runSql } from '../stack/containers.js';
import { CONTAINERS } from '../stack/stack-config.js';
import {
  addToCart,
  checkAccessibility,
  create,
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

test('a guest opens the order from the confirmation email in another browser (#433 R4)', async ({
  page,
  browser,
}) => {
  const email = uniqueEmail();
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { ...guest, email, phone: uniquePhone() });
  await placeOrder(page, /Оплата при отриманні/);
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(/Замовлення №\d+/);
  const number = (await heading.textContent())?.match(/№(\d+)/)?.[1] ?? 'missing';

  // Only the worker sends it: the outbox, the queue and the job have run.
  const text = await emailText(email, `Замовлення №${number}`);
  expect(text).toContain('Разом: 300,00');
  const link = linkIn(text, /^\/orders\//);

  const elsewhere = await browser.newContext();
  const other = await elsewhere.newPage();
  try {
    const { origin, pathname } = new URL(link);
    // The order's address alone opens nothing.
    await other.goto(origin + pathname);
    await expect(other.getByText(/№\d/)).toHaveCount(0);
    await other.goto('about:blank');
    await other.goto(link);
    await expect(other.getByRole('heading', { level: 1 })).toHaveText(`Замовлення №${number}`);
    await expect(other).toHaveURL(origin + pathname);
  } finally {
    await elsewhere.close();
  }
});

test("LiqPay's form leaves checkout, and the order page sees the payment (#430 TP5)", async ({
  page,
}) => {
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { ...guest, phone: uniquePhone() });
  await placeOrder(page, /Карткою онлайн — LiqPay/);

  // An address of its own, which the page's Content-Security-Policy has to allow.
  await expect(page).toHaveURL(/127\.0\.0\.1:4120\/liqpay\/pay\//);
  await expect(page.getByText('300.00 UAH')).toBeVisible();
  await page.getByRole('button', { name: 'success' }).click();
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}\?from=bank$/);
  await expect(page.getByText('Оплачено').first()).toBeVisible({ timeout: 30_000 });
});

test('a new city takes the old branch away, so no parcel goes to the wrong city (#430 TP3)', async ({
  page,
}) => {
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { ...guest, phone: uniquePhone() });
  await page.getByRole('combobox', { name: 'Місто' }).fill('Дослі');
  await page.getByRole('option', { name: /Дослідне/ }).click();
  const branch = page.getByRole('radio', { name: /Відділення №7/ });
  await expect(branch).toBeVisible();

  await placeOrder(page, /Оплата при отриманні/);
  await expect(page.getByText('Виберіть відділення або поштомат').first()).toBeVisible();
  await expect(page).toHaveURL(/\/checkout$/);

  await branch.check();
  await placeOrder(page, /Оплата при отриманні/);
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Дослідне, Нова, 7')).toBeVisible();
});

/** Orders a hat by card, and the bank declines it: back on the order page, which says so. */
async function declinedOrder(page: Page): Promise<void> {
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { ...guest, phone: uniquePhone() });
  await placeOrder(page, /Карткою онлайн — monobank/);
  await expect(page).toHaveURL(/127\.0\.0\.1:4119\/monobank\/pay\//);
  await page.getByRole('button', { name: 'failure' }).click();
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}\?from=bank$/);
  await expect(
    page.getByText('Банк відхилив оплату. Спробуйте ще раз або іншу картку.'),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Очікує оплати').first()).toBeVisible();
}

const NO_ANSWER = /^Відповідь не надійшла/;
const confirmOrder = (page: Page) => page.getByRole('button', { name: 'Підтвердити замовлення' });

/** The shop does what it was asked, and the browser never hears of it, nor gets a cookie. */
async function loseAnswers(page: Page, path: string): Promise<void> {
  await page.route(path, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const context = page.context();
    const before = await context.cookies();
    await route.fetch({ maxRedirects: 0 });
    await context.clearCookies();
    await context.addCookies(before);
    return route.abort('connectionreset');
  });
}

const ordersOf = (email: string) =>
  runSql(
    CONTAINERS.postgres,
    `SELECT count(*) FROM orders WHERE customer_email = '${email}';`,
  ).trim();

test('the connection drops while a guest orders: the form stays, and there is one order (#771)', async ({
  page,
}, testInfo) => {
  const email = uniqueEmail();
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { ...guest, email, phone: uniquePhone() });
  await page.getByText('Додати коментар до замовлення').click();
  const note = page.getByLabel('Коментар до замовлення');
  await note.fill('Подзвоніть увечері.');

  // Before the request reaches the shop: nothing is ordered.
  await page.route('**/checkout', (route) => route.abort('internetdisconnected'));
  await placeOrder(page, /Оплата при отриманні/);
  await expect(page.getByText(NO_ANSWER)).toBeVisible();
  await checkAccessibility(page, testInfo, '/checkout without a connection');
  await expect(page.getByLabel('Прізвище')).toHaveValue('Коваль');
  await expect(page.getByLabel('Електронна пошта')).toHaveValue(email);
  await expect(note).toHaveValue('Подзвоніть увечері.');
  await expect(page.getByRole('radio', { name: /Відділення №1/ })).toBeChecked();
  await expect(page.getByRole('radio', { name: /Оплата при отриманні/ })).toBeChecked();
  expect(ordersOf(email)).toBe('0');
  await page.unroute('**/checkout');

  // After the order is placed.
  await loseAnswers(page, '**/checkout');
  await confirmOrder(page).click();
  await expect.poll(() => ordersOf(email)).toBe('1');
  await expect(confirmOrder(page)).toBeEnabled();
  await expect(page.getByText(NO_ANSWER)).toBeVisible();
  await page.unroute('**/checkout');

  await confirmOrder(page).click();
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Замовлення №\d+/);
  expect(ordersOf(email)).toBe('1');
});

test('a customer changes the form after a lost answer, and gets the order placed first (#771)', async ({
  page,
}) => {
  const customer = await newCustomer();
  await page.goto('/login');
  await signIn(page, customer);
  await expect(page).toHaveURL(/\/account$/);
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { phone: uniquePhone() });
  await loseAnswers(page, '**/checkout');
  await placeOrder(page, /Оплата при отриманні/);
  await expect(page.getByText(NO_ANSWER)).toBeVisible();
  await page.unroute('**/checkout');

  await page.getByLabel("Ім'я", { exact: true }).fill('Софія');
  await confirmOrder(page).click();
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}\?placed=earlier$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Замовлення №\d+/);
  expect(ordersOf(customer.email)).toBe('1');
});

test('a card payment survives a lost answer, at checkout and on the order page (#771)', async ({
  page,
}) => {
  const email = uniqueEmail();
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { ...guest, email, phone: uniquePhone() });
  await loseAnswers(page, '**/checkout');
  await placeOrder(page, /Карткою онлайн — monobank/);
  await expect(page.getByText(NO_ANSWER)).toBeVisible();
  await page.unroute('**/checkout');
  await confirmOrder(page).click();
  await expect(page).toHaveURL(/127\.0\.0\.1:4119\/monobank\/pay\//);
  expect(ordersOf(email)).toBe('1');

  await page.getByRole('button', { name: 'failure' }).click();
  const pay = page.getByRole('button', { name: 'Оплатити', exact: true });
  await expect(pay).toBeVisible({ timeout: 30_000 });
  await hydrated(pay);
  await page.getByRole('radio', { name: /Карткою онлайн — monobank/ }).check();
  await loseAnswers(page, '**/orders/**');
  await pay.click();
  await expect(page.getByText(NO_ANSWER)).toBeVisible();
  await page.unroute('**/orders/**');
  await pay.click();
  await expect(page).toHaveURL(/127\.0\.0\.1:4119\/monobank\/pay\//);
  await page.getByRole('button', { name: 'success' }).click();
  await expect(page.getByText('Оплату отримано.')).toBeVisible({ timeout: 30_000 });
  expect(ordersOf(email)).toBe('1');
});

test('the bank declines the card, and the customer pays again (#582)', async ({ page }) => {
  await declinedOrder(page);
  const order = new URL(page.url()).pathname;

  const pay = page.getByRole('button', { name: 'Оплатити', exact: true });
  await hydrated(pay);
  await page.getByRole('radio', { name: /Карткою онлайн — monobank/ }).check();
  await pay.click();
  await expect(page).toHaveURL(/127\.0\.0\.1:4119\/monobank\/pay\//);
  await expect(page.getByText('300.00 UAH')).toBeVisible();
  await page.getByRole('button', { name: 'success' }).click();

  // The same order, not a second one.
  await expect(page).toHaveURL(new RegExp(`${order}\\?from=bank$`));
  await expect(page.getByText('Оплату отримано.')).toBeVisible({ timeout: 30_000 });
  await expect(pay).toBeHidden();
});

test('the bank declines the card, and the customer switches to cash on delivery (#582)', async ({
  page,
}) => {
  await declinedOrder(page);
  const change = page.getByRole('button', { name: 'Оплатити при отриманні' });
  await hydrated(change);
  await change.click();
  await expect(page.getByText('Прийнято, оплата при отриманні').first()).toBeVisible();
  await expect(page.getByText('Оплата при отриманні у відділенні.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Оплатити', exact: true })).toBeHidden();
});

test('a customer cancels an order, and its last piece is on sale again (#582)', async ({
  page,
  browser,
}) => {
  const lastPiece = `
    UPDATE stock_levels SET on_hand = reserved + 1, version = version + 1
    WHERE variant_id = (SELECT id FROM product_variants WHERE sku = 'E2E-SNK-41');`;
  runSql(CONTAINERS.postgres, lastPiece);
  const openSize41 = async (visitor: Page) => {
    await visitor.goto(`/product/${stack().products.sneakers}`);
    const size = visitor
      .getByRole('navigation', { name: 'Розмір' })
      .getByRole('link', { name: '41' });
    await hydrated(size);
    await size.click();
    await expect(visitor.getByText('Розмір: 41')).toBeVisible();
    const add = visitor.getByRole('button', { name: 'Додати в кошик' });
    await hydrated(add);
    return add;
  };
  const elsewhere = await browser.newContext();
  try {
    // Someone else has the page open before the last piece is ordered.
    const other = await elsewhere.newPage();
    const otherAdd = await openSize41(other);
    // The product page is kept for five minutes, but not past a sale or its end (#643).
    const third = await elsewhere.newPage();
    const size41Shows = (stock: string) =>
      expect(async () => {
        await third.goto(`/product/${stack().products.sneakers}`);
        await third
          .getByRole('navigation', { name: 'Розмір' })
          .getByRole('link', { name: /^41/ })
          .click();
        await expect(third.getByText('Розмір: 41')).toBeVisible({ timeout: 1_000 });
        await expect(third.getByRole('main').getByText(stock).first()).toBeVisible({
          timeout: 500,
        });
      }).toPass({ timeout: 15_000 });

    await (await openSize41(page)).click();
    await expect(page.getByText('Додано в кошик')).toBeVisible();
    await fillCheckout(page, { ...guest, phone: uniquePhone() });
    await placeOrder(page, /Оплата при отриманні/);
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);

    await otherAdd.click();
    await expect(other.getByText('Стільки немає в наявності.')).toBeVisible();
    await size41Shows('Немає в наявності');

    const cancel = page.getByRole('button', { name: 'Скасувати замовлення' });
    await hydrated(cancel);
    await cancel.click();
    await page.getByRole('button', { name: 'Так, скасувати' }).click();
    await expect(page.getByText('Скасовано').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Купити знову' })).toBeVisible();
    await size41Shows('Є в наявності');

    await otherAdd.click();
    await expect(other.getByText('Додано в кошик')).toBeVisible();
  } finally {
    await elsewhere.close();
    runSql(CONTAINERS.postgres, lastPiece.replace('reserved + 1', 'reserved + 100'));
  }
});

test('a discount code lowers the total, and the order shows it (#582)', async ({ page }) => {
  // A new code each time: a retry must not find the first try's.
  const code = `E2E-${randomBytes(4).toString('hex').toUpperCase()}`;
  await create('/admin/discount-codes', { code, value: { kind: 'percent', percent: 10 } });
  await addToCart(page, stack().products.hat);
  await fillCheckout(page, { ...guest, phone: uniquePhone() });

  // The page has two of these, one hidden: below the form on a phone, in the summary otherwise.
  const field = page.getByLabel('Маєте промокод?').filter({ visible: true });
  const apply = page.getByRole('button', { name: 'Застосувати' }).filter({ visible: true });
  await field.fill('E2E-NONE');
  await apply.click();
  await expect(page.getByRole('main').getByRole('alert').filter({ visible: true })).toBeVisible();
  await expect(page.getByText('270,00 ₴')).toHaveCount(0);

  await field.fill(code.toLowerCase());
  await apply.click();
  await expect(
    page.getByText(`Промокод ${code} застосовано`).filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByText('270,00 ₴').filter({ visible: true }).first()).toBeVisible();

  await placeOrder(page, /Оплата при отриманні/);
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  await expect(page.getByText('−30,00 ₴')).toBeVisible();
  await expect(page.getByText('270,00 ₴')).toBeVisible();
});
