import type { Page } from '@playwright/test';

import {
  asStaff,
  checkAccessibility,
  expect,
  hydrated,
  newCustomer,
  signIn,
  test,
  uniqueEmail,
} from './shop.js';

interface SoldOut {
  readonly items: { readonly id: string; readonly slug: string }[];
}

/** A seeded fabric without stock. */
async function soldOut(): Promise<{ id: string; slug: string }> {
  const { items } = await asStaff<SoldOut>(
    'GET',
    `/admin/products?q=${encodeURIComponent('Тканина 07')}`,
  );
  const [product] = items;
  if (product === undefined) throw new Error('The seed has no sold-out fabric');
  return product;
}

const askButton = (page: Page) => page.getByRole('button', { name: 'Повідомити мене' });

test('a visitor asks for an email when a sold-out fabric is back, and staff see it (#751) @phone', async ({
  page,
}, testInfo) => {
  const { id, slug } = await soldOut();
  const waiting = async () => {
    const product = await asStaff<{ variants: { waiting: number }[] }>(
      'GET',
      `/admin/products/${id}`,
    );
    return product.variants[0]?.waiting ?? 0;
  };
  const before = await waiting();
  await page.goto(`/product/${slug}`);
  await hydrated(askButton(page));
  await expect(page.getByRole('button', { name: 'Додати в кошик' })).toHaveCount(0);

  await page.getByLabel('Електронна пошта').fill('olena');
  await askButton(page).click();
  await expect(page.getByText('Перевірте адресу пошти.')).toBeVisible();
  await expect(page.getByLabel('Електронна пошта')).toHaveValue('olena');
  await checkAccessibility(page, testInfo, 'the back-in-stock form with a mistake');

  const email = uniqueEmail();
  await page.getByLabel('Електронна пошта').fill(email);
  await page.route('**/product/**', (route) => route.abort());
  await askButton(page).click();
  await expect(page.getByText('Відповідь не надійшла.')).toBeVisible();
  await expect(page.getByLabel('Електронна пошта')).toHaveValue(email);
  await page.unroute('**/product/**');
  await askButton(page).click();
  const done = page.getByText(`Готово! Ми напишемо на ${email}`);
  await expect(done).toBeVisible();
  await expect(page.getByRole('status').filter({ has: done })).toBeFocused();
  await checkAccessibility(page, testInfo, 'the back-in-stock form after sending');
  // Another project may add its own at the same time.
  expect(await waiting()).toBeGreaterThan(before);
});

test('a signed-in customer finds their address in the form', async ({ page }) => {
  const customer = await newCustomer();
  const { slug } = await soldOut();
  await page.goto('/login');
  await signIn(page, customer);
  await expect(page).toHaveURL(/\/account$/);
  await page.goto(`/product/${slug}`);
  await expect(page.getByLabel('Електронна пошта')).toHaveValue(customer.email);
});

test('the page of the link in the email says when the link is broken', async ({
  page,
}, testInfo) => {
  await page.goto(`/stop-notifications#token=v2.${'a'.repeat(300)}`);
  await expect(page.getByText('Це посилання не працює.')).toBeVisible();
  // The token does not stay in the address bar.
  await expect(page).toHaveURL(/\/stop-notifications$/);
  await checkAccessibility(page, testInfo, 'the stop-notifications page');
});
