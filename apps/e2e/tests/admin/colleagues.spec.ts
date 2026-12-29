import { randomBytes } from 'node:crypto';

import { runSql } from '../../stack/containers.js';
import { CONTAINERS, STOREFRONT } from '../../stack/stack-config.js';
import {
  addToCart,
  create,
  expect,
  fillCheckout,
  hydrated,
  placeOrder,
  stack,
  uniquePhone,
} from '../shop.js';
import { test } from './admin.js';

/** What a colleague saves meanwhile, and what is saved in the end. */
const sql = (statement: string) => runSql(CONTAINERS.postgres, statement).trim();

test('a refused delivery change does not put back a phone a colleague corrected (#577)', async ({
  browser,
  staff,
}) => {
  const customer = await browser.newContext({ baseURL: STOREFRONT });
  const shop = await customer.newPage();
  await addToCart(shop, stack().products.sneakers);
  await fillCheckout(shop, {
    lastName: 'Коваль',
    firstName: 'Олена',
    email: 'olena@example.com',
    phone: uniquePhone(),
  });
  await placeOrder(shop, /Оплата при отриманні/);
  const placed = shop.getByRole('heading', { level: 1, name: /Замовлення №\d+/ });
  const number = (await placed.textContent())?.match(/№(\d+)/)?.[1] ?? 'missing';
  await customer.close();

  const office = await browser.newContext({ storageState: staff });
  const page = await office.newPage();
  await page.goto('/orders');
  await page.getByRole('link', { name: `№${number}` }).click();
  await page.getByText('Змінити доставку або отримувача', { exact: true }).click();
  const city = page.getByRole('combobox', { name: 'Місто' });
  await hydrated(city);
  const choosePoint = async () => {
    await city.fill('Дослід');
    await page.getByRole('option', { name: /Дослідне/ }).click();
    await page.getByRole('radio', { name: /Відділення №7/ }).check();
  };
  await page.getByLabel("Ім'я", { exact: true }).fill('Ольга');
  await choosePoint();

  const corrected = '+380670000577';
  const branch = (active: boolean) =>
    sql(
      `UPDATE pickup_points SET is_active = ${String(active)} WHERE provider_ref = 'e2e-other-branch';`,
    );
  sql(`UPDATE orders SET customer_phone = '${corrected}' WHERE number = ${number};`);
  branch(false);
  try {
    await page.getByRole('button', { name: 'Зберегти зміни' }).click();
    await expect(page.getByText('Це відділення вже не працює. Виберіть інше.')).toBeVisible();
  } finally {
    branch(true);
  }
  // Their own change stays; the untouched phone shows the colleague's.
  await expect(page.getByLabel("Ім'я", { exact: true })).toHaveValue('Ольга');
  await expect(page.getByLabel('Телефон')).toHaveValue(corrected);

  await choosePoint();
  await page.getByRole('button', { name: 'Зберегти зміни' }).click();
  await expect(page.getByText('Доставку змінено.')).toBeVisible();
  expect(
    sql(`SELECT customer_first_name, customer_phone FROM orders WHERE number = ${number};`),
  ).toBe(`Ольга|${corrected}`);
  await office.close();
});

test('another form on the page does not hide that a colleague changed the category (#577)', async ({
  browser,
  staff,
}) => {
  const slug = `e2e-${randomBytes(4).toString('hex')}`;
  const { id } = await create('/admin/categories', {
    name: { uk: 'Стрічки', en: 'Ribbons' },
    slug,
    parentId: null,
  });
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto(`/categories/${id}`);
  const save = page.getByRole('button', { name: 'Зберегти', exact: true }).first();
  await hydrated(save);
  await page.getByLabel('Назва українською').fill('Мої стрічки');
  const text = page.getByRole('textbox', { name: 'Текст про категорію українською' });
  await text.click();
  await page.keyboard.type('Пишіть на my_shop@shop.example');

  sql(
    `UPDATE categories SET name = '{"uk":"Тасьма","en":"Braid"}', description = '{"uk":"Текст колеги"}', version = version + 1 WHERE id = '${id}';`,
  );
  // Refused, and the page is loaded again: now it knows the colleague's version.
  await page.getByText('Видалити категорію', { exact: true }).click();
  await page.getByRole('button', { name: 'Так, видалити' }).click();
  await expect(page.getByText(/Категорію щойно змінив хтось інший/)).toBeVisible();
  // What is being typed stays, though the page has the colleague's text now.
  await expect(text).toHaveText('Пишіть на my_shop@shop.example');

  await save.click();
  await expect(page.getByText(/Зараз: «Тасьма»/)).toBeVisible();
  await expect(page.getByText('Текст колеги')).toBeVisible();
  await expect(text).toHaveText('Пишіть на my_shop@shop.example');
  expect(sql(`SELECT name->>'uk' FROM categories WHERE id = '${id}';`)).toBe('Тасьма');
  await context.close();
});
