import { randomBytes } from 'node:crypto';

import { asStaff, create, expect, removeAsStaff, test } from './shop.js';

/** An address no other test uses. */
const address = (name: string) => `${name}-${randomBytes(4).toString('hex')}`;

test('old links to a product and a category lead to their new addresses (#626)', async ({
  page,
}) => {
  const [oldCategory, newCategory] = [address('stara'), address('nova')];
  const [oldProduct, newProduct] = [address('staryi'), address('novyi')];
  // Names no other test looks for: the shop is shared, and these are in its menus meanwhile.
  const category = await create('/admin/categories', {
    name: { uk: 'Переїзд', en: 'Relocated' },
    slug: oldCategory,
    parentId: null,
  });
  const product = await create('/admin/products', {
    categoryId: category.id,
    name: { uk: 'Мандрівник', en: 'Traveller' },
    slug: oldProduct,
    status: 'active',
    variants: [{ sku: address('E2E'), price: { amount: 10_000, currency: 'UAH' }, attributes: {} }],
  });

  await asStaff('PATCH', `/admin/products/${product.id}`, { version: 1, slug: newProduct });
  await asStaff('PATCH', `/admin/categories/${category.id}`, { version: 1, slug: newCategory });

  for (const [from, to] of [
    [`/product/${oldProduct}?variant=x`, `/product/${newProduct}?variant=x`],
    [`/en/product/${oldProduct}`, `/en/product/${newProduct}`],
    [`/catalog/${oldCategory}?sort=price_asc`, `/catalog/${newCategory}?sort=price_asc`],
    [`/en/catalog/${oldCategory}`, `/en/catalog/${newCategory}`],
  ] as const) {
    const answer = await page.request.get(from, { maxRedirects: 0 });
    expect(answer.status(), from).toBe(308);
    const { pathname, search } = new URL(answer.headers().location ?? '', answer.url());
    expect(pathname + search).toBe(to);
    // Kept by a browser, it would loop once the address is changed back.
    expect(answer.headers()['cache-control'], from).toContain('no-store');
  }

  await page.goto(`/product/${oldProduct}`);
  await expect(page).toHaveURL(new RegExp(`/product/${newProduct}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Мандрівник');
  await page.goto(`/catalog/${oldCategory}`);
  await expect(page).toHaveURL(new RegExp(`/catalog/${newCategory}$`));
  await expect(page.getByRole('link', { name: /Мандрівник/ }).first()).toBeVisible();

  // Changed back while visitors still have the redirects: no loop.
  await asStaff('PATCH', `/admin/products/${product.id}`, { version: 2, slug: oldProduct });
  await page.goto(`/product/${oldProduct}`);
  await expect(page).toHaveURL(new RegExp(`/product/${oldProduct}$`));

  expect((await page.request.get(`/catalog/${address('nema')}`)).status()).toBe(404);

  await removeAsStaff(`/admin/products/${product.id}`, 3);
  await removeAsStaff(`/admin/categories/${category.id}`, 2);
});
