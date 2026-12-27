import { createServer } from 'node:http';
import type { Server } from 'node:http';

import { ANALYTICS_SITE_ID, PORTS } from '../stack/stack-config.js';
import { addToCart, expect, fillCheckout, placeOrder, stack, test, uniquePhone } from './shop.js';

/** This visitor's browser, so that counts of an earlier test's page are not taken for its own. */
const BROWSER = 'Mozilla/5.0 (analytics test)';
const SECRET = 't'.repeat(43);

interface Count {
  type: string;
  payload: Record<string, unknown>;
}
let counts: Count[] = [];
let umami: Server;

/** What Umami would be told, here kept to look at. */
test.beforeAll(async () => {
  umami = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const count = JSON.parse(body) as Count;
      if (count.payload.userAgent === BROWSER) counts.push(count);
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => umami.listen(PORTS.fakeUmami, '127.0.0.1', resolve));
});
test.afterAll(() => {
  umami.closeAllConnections();
  umami.close();
});
test.beforeEach(() => {
  counts = [];
});
test.use({ userAgent: BROWSER });

/** Pages by address and steps by name, in any order: each is sent on its own. */
const counted = () => counts.map(({ payload }) => payload.name ?? payload.url).sort();

test('an order is counted step by step, without anything about the customer (#676)', async ({
  page,
  context,
}) => {
  const { products } = stack();
  const phone = uniquePhone();
  await page.goto('/catalog?q=капелюх&utm_source=newsletter', {
    referer: 'https://mail.example/olena',
  });
  await expect.poll(counted).toEqual(['/catalog?utm_source=newsletter']);
  expect(counts[0]?.payload.referrer).toBe('https://mail.example/');

  await addToCart(page, products.hat);
  await fillCheckout(page, {
    lastName: 'Коваль',
    firstName: 'Олена',
    email: 'olena@example.com',
    phone,
  });
  await placeOrder(page, /Оплата при отриманні/);
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  const orderId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  await expect
    .poll(counted)
    .toEqual(expect.arrayContaining(['/orders', 'Відкрили товар', 'Додали в кошик', 'Замовили']));
  // Each step once, the page of the order as every other order's.
  const steps = counts.flatMap(({ payload }) => (payload.name === undefined ? [] : [payload.name]));
  expect(steps.sort()).toEqual([
    'Відкрили товар',
    'Додали в кошик',
    'Замовили',
    'Почали оформлення',
  ]);

  await page.goto(`/reset-password#token=${SECRET}`);
  await expect.poll(counted).toContain('/reset-password');

  const everything = decodeURIComponent(JSON.stringify(counts));
  for (const personal of ['капелюх', 'olena', 'Олена', 'Коваль', orderId, SECRET]) {
    expect(everything).not.toContain(personal);
  }
  expect(everything.replaceAll(/\D/g, '')).not.toContain(phone.replaceAll(/\D/g, '').slice(-9));
  for (const { payload } of counts) {
    expect(payload.website).toBe(ANALYTICS_SITE_ID);
    const allowed = ['website', 'hostname', 'url', 'name', 'referrer', 'userAgent', 'ip'];
    expect(Object.keys(payload).filter((field) => !allowed.includes(field))).toEqual([]);
  }
  // No cookie is set for counting.
  const cookies = (await context.cookies()).map(({ name }) => name);
  expect(
    cookies.filter((name) => !/^(__Host-(cart|cart-count|orders|session)|NEXT_LOCALE)$/.test(name)),
  ).toEqual([]);
});

test('the privacy policy says what is counted (#676)', async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { name: 'Статистика відвідувань' })).toBeVisible();
  await expect(page.getByText('статистика відвідувань — один рік')).toBeVisible();
  await expect(page.getByText('analytics}}')).toHaveCount(0);
});

test('a page opened from another page of the shop is counted once (#676)', async ({ page }) => {
  await page.goto('/en');
  await expect.poll(counted).toEqual(['/en']);
  await page.getByRole('link', { name: 'Catalog' }).first().click();
  await expect(page).toHaveURL(/\/en\/catalog/);
  await expect.poll(counted).toEqual(['/en', '/en/catalog']);
  // A filter changes only the query: the same page.
  await page.goto('/en/catalog?q=hat');
  await expect.poll(counted).toEqual(['/en', '/en/catalog', '/en/catalog']);
  expect(counts.every(({ payload }) => payload.referrer === undefined)).toBe(true);
});
