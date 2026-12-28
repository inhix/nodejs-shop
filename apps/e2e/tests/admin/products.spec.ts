import { randomBytes } from 'node:crypto';

import { STOREFRONT } from '../../stack/stack-config.js';
import { expect, hydrated } from '../shop.js';
import { choose, test } from './admin.js';

test('a new fabric with two colours, stock and a photo appears in the shop', async ({
  browser,
  staff,
}) => {
  const code = randomBytes(3).toString('hex');
  const name = `Оксамит ${code}`;
  const sku = `E2E-NEW-${code.toUpperCase()}`;
  const office = await browser.newContext({ storageState: staff });
  const page = await office.newPage();

  await page.goto('/products');
  await page.getByRole('link', { name: 'Додати товар' }).click();
  const create = page.getByRole('button', { name: 'Створити чернетку' });
  await hydrated(create);
  await page.getByLabel('Назва українською').fill(name);
  await choose(page.getByLabel('Категорія'), 'Тканини');
  await choose(page.getByLabel('Як продається'), 'На метри (тканина)');
  await page.getByLabel('Артикул').fill(sku);
  await page.getByLabel('Ціна, ₴').fill('250,50');
  await create.click();
  await expect(page.getByText('Чернетку створено.')).toBeVisible();

  const edit = page.getByRole('button', { name: `Змінити ${sku}`, exact: true });
  await hydrated(edit);
  await edit.click();
  await page.getByLabel('Колір', { exact: true }).fill('смарагдовий');
  await page.getByRole('button', { name: 'Зберегти варіант' }).click();
  await expect(page.getByText('смарагдовий').first()).toBeVisible();

  const variants = page.getByRole('region', { name: 'Варіанти' });
  await variants.getByRole('button', { name: 'Додати варіант' }).click();
  const added = variants.locator('form');
  await added.getByLabel('Колір', { exact: true }).fill('гранатовий');
  await added.getByLabel('Артикул').fill(`${sku}-2`);
  await added.getByLabel('Ціна за метр, ₴').fill('250,50');
  await added.getByRole('button', { name: 'Додати варіант' }).click();
  await expect(page.getByRole('button', { name: `Змінити ${sku}-2` })).toBeVisible();

  await page.getByRole('button', { name: `Залишок ${sku}`, exact: true }).click();
  await page.getByLabel('Скільки вільно для продажу, м').fill('12,5');
  await choose(page.getByLabel('Причина'), 'Прийшов товар');
  await page.getByRole('button', { name: 'Зберегти залишок' }).click();
  await expect(page.getByText('Можна продати: 12,5 м')).toBeVisible();

  // Any real photo will do: one of this page, with a hidden comment as a phone would add (#601).
  const picture = await page.screenshot({ type: 'jpeg' });
  const comment = Buffer.from('\xff\xfe\x00\x0bgps-place', 'latin1');
  const photo = Buffer.concat([picture.subarray(0, 2), comment, picture.subarray(2)]);
  await page
    .getByLabel('Додати фото')
    .setInputFiles({ name: 'oksamyt.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(page.getByText('oksamyt.jpg: додано')).toBeVisible();

  // Its description in both languages, saved together (#722).
  const photos = page.getByRole('region', { name: 'Фото' });
  await photos.getByRole('button', { name: /^Опис і варіант/ }).click();
  await photos.getByLabel('Що на фото, українською').fill('Смарагдовий оксамит');
  await photos
    .getByRole('group', { name: 'Мова опису фото' })
    .getByRole('button', { name: /^Англійська.*1 без перекладу/ })
    .click();
  await expect(
    photos.getByText('Українською: Смарагдовий оксамит').filter({ visible: true }),
  ).toBeVisible();
  await photos.getByLabel('Що на фото, англійською').fill('Emerald velvet');
  await photos.getByRole('button', { name: 'Зберегти опис' }).click();
  await expect(photos.getByText('Збережено.')).toBeVisible();

  await choose(page.getByLabel('Статус'), 'У продажу');
  await page.getByRole('button', { name: 'Зберегти', exact: true }).click();
  await expect(page.getByText('Збережено.').first()).toBeVisible();

  const customer = await browser.newContext({ baseURL: STOREFRONT });
  const shop = await customer.newPage();
  await shop.goto(`/catalog?q=${encodeURIComponent(name)}`);
  // Not the search's own link, which has the name too and removes it.
  await shop.locator('a[href^="/product/"]', { hasText: name }).first().click();
  await expect(shop.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(shop.getByText('250,50').first()).toBeVisible();
  await expect(shop.getByRole('link', { name: /смарагдовий/ })).toBeVisible();
  await expect(shop.getByRole('link', { name: /гранатовий/ })).toBeVisible();
  const shown = shop.getByRole('main').getByRole('img').first();
  // Downloaded and decoded, not only an <img> on the page.
  await expect
    .poll(() => shown.evaluate((image) => (image as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  const published = await shop.request.get((await shown.getAttribute('src')) ?? '');
  expect(published.ok()).toBe(true);
  expect((await published.body()).includes('gps-place')).toBe(false);
  await expect(shop.getByRole('button', { name: 'Додати в кошик' })).toBeEnabled();

  // A sale (#752): the shop sells at its price at once.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format();
  await edit.click();
  const form = variants.locator('form');
  await form.getByLabel('Ціна зі знижкою за метр, ₴').fill('250,50');
  await form.getByLabel('Перший день').fill(today);
  await form.getByLabel('Останній день').fill(today);
  await form.getByRole('button', { name: 'Зберегти варіант' }).click();
  await expect(form.getByText('Ціна зі знижкою має бути нижчою за звичайну.')).toBeVisible();
  await form.getByLabel('Ціна зі знижкою за метр, ₴').fill('200');
  await form.getByRole('button', { name: 'Зберегти варіант' }).click();
  await expect(variants.getByText(/^Зараз 200,00/)).toBeVisible();
  await expect(async () => {
    await shop.reload();
    await expect(shop.getByText('200,00').first()).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await customer.close();
  await office.close();
});
