import { checkAccessibility, expect, hydrated, stack, test } from './shop.js';

/** The product page in E1 (#383): route, key facts, specs, folded description, similar items. */
test('the product page shows the route, key facts, a folded description and similar fabrics @phone', async ({
  page,
}, testInfo) => {
  const { products } = stack();
  await page.goto(`/product/${products.fabric}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Тканина 01');
  // The route ends before the product: its name is the heading.
  const route = page.getByRole('navigation', { name: 'Ви тут' });
  await expect(route.getByRole('link', { name: 'Тканини' })).toBeVisible();
  await expect(page.getByText('100% бавовна · 150 см · 120 г/м²')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Характеристики' })).toBeVisible();

  const description = page.getByRole('region', { name: 'Опис' });
  const more = description.getByRole('button', { name: 'Читати повністю' });
  await hydrated(more);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const last = description.getByText('Остання фраза довгого опису для тестів.');
  // Folded: the last paragraph is below the fold of the box.
  expect(
    await last.evaluate((element) => {
      const box = element.closest('[id]')?.getBoundingClientRect();
      return box !== undefined && element.getBoundingClientRect().top > box.bottom;
    }),
  ).toBe(true);
  await more.click();
  await expect(description.getByRole('button', { name: 'Згорнути' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(
    await last.evaluate((element) => {
      const box = element.closest('[id]')?.getBoundingClientRect();
      return box !== undefined && element.getBoundingClientRect().bottom <= box.bottom + 1;
    }),
  ).toBe(true);

  const similar = page.getByRole('region', { name: 'Схожі тканини' });
  const cards = similar.getByRole('listitem');
  await expect(cards.filter({ visible: true })).toHaveCount(4);
  await expect(similar.getByRole('link', { name: /Тканина 01/ })).toHaveCount(0);
  await checkAccessibility(page, testInfo, 'the product page');
});

test('the gallery never covers the specs while scrolling (owner, #383)', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one width with a sticky-capable layout');
  const { products } = stack();
  // A tablet's width: the specs span both columns under the gallery.
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto(`/product/${products.fabric}`);
  const specs = page.getByRole('region', { name: 'Характеристики' });
  await specs.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 200);
  const gallery = page.locator('article > div').first();
  const [g, s] = await Promise.all([gallery.boundingBox(), specs.boundingBox()]);
  if (g === null || s === null) throw new Error('No layout boxes');
  const overlaps =
    g.y < s.y + s.height && s.y < g.y + g.height && g.x < s.x + s.width && s.x < g.x + g.width;
  expect(overlaps).toBe(false);
});

test('on a phone a long spec list shows five rows until "Усі характеристики" @phone', async ({
  page,
}, testInfo) => {
  const { products } = stack();
  await page.goto(`/product/${products.fabric}`);
  const specs = page.getByRole('region', { name: 'Характеристики' });
  const last = specs.getByText('Країна виробництва');
  if (testInfo.project.name !== 'phone') {
    // Wide screens show every row, in two columns, and no button.
    await expect(last).toBeVisible();
    await expect(specs.getByRole('button')).toHaveCount(0);
    return;
  }
  const all = specs.getByRole('button', { name: 'Усі характеристики (8)' });
  await hydrated(all);
  await expect(all).toHaveAttribute('aria-expanded', 'false');
  await expect(specs.getByRole('term')).toHaveCount(5);
  await expect(last).toBeHidden();
  await all.click();
  await expect(last).toBeVisible();
  await expect(specs.getByRole('button', { name: 'Згорнути' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await checkAccessibility(page, testInfo, 'the unfolded specs');
});

test('sizes are chosen by their own buttons, named on the page (#383)', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one width is enough for the choices');
  const { products } = stack();
  await page.goto(`/product/${products.sneakers}`);
  const sizes = page.getByRole('navigation', { name: 'Розмір' });
  await expect(page.getByText('Розмір: 40')).toBeVisible();
  const big = sizes.getByRole('link', { name: '41' });
  await hydrated(big);
  await big.click();
  await expect(page).toHaveURL(/\?variant=/);
  await expect(page.getByText('Розмір: 41')).toBeVisible();
  await expect(big).toHaveAttribute('aria-current', 'true');
});

test('on a phone the purchase bar follows once the button scrolls away, and adds the length @phone', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the bar is for narrow screens');
  const { products } = stack();
  await page.goto(`/product/${products.fabric}`);
  const bar = page.getByRole('region', { name: 'Купити' });
  const add = page.getByRole('button', { name: 'Додати в кошик' }).first();
  await hydrated(add);
  await expect(bar).toBeHidden();
  await page.getByRole('region', { name: 'Опис' }).scrollIntoViewIfNeeded();
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('Тканина 01 · 0,5 м');
  await expect(bar).toContainText('250,00 ₴');
  await checkAccessibility(page, testInfo, 'the purchase bar');
  await bar.getByRole('button', { name: 'Додати в кошик' }).click();
  await expect(page.getByText('Додано в кошик')).toBeAttached();
});
