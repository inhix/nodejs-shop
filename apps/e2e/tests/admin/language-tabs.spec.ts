import { randomBytes } from 'node:crypto';

import { API } from '../../stack/stack-config.js';
import { asStaff, checkAccessibility, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

test("a product's texts are edited one language at a time, and saved together", async ({
  browser,
  staff,
}, testInfo) => {
  const code = randomBytes(3).toString('hex');
  const { items } = (await (await fetch(`${API}/store/products?limit=1`)).json()) as {
    items: { categoryId: string }[];
  };
  const { id } = await asStaff('POST', '/admin/products', {
    categoryId: items[0]?.categoryId,
    name: { uk: `Батист ${code}` },
    description: { uk: 'Тонкий і **легкий**.' },
    details: { extra: [{ label: { uk: 'Плетіння' }, value: { uk: 'полотняне' } }] },
    variants: [
      {
        measure: 'length',
        sku: `E2E-L-${code}`,
        pricePerMetre: { amount: 10_000, currency: 'UAH' },
      },
    ],
  });
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto(`/products/${id}`);
  const languages = page.getByRole('group', { name: 'Мова текстів' });
  const ukrainian = languages.getByRole('button', { name: /Українська/ });
  const english = languages.getByRole('button', { name: /Англійська/ });
  const russian = languages.getByRole('button', { name: /Російська/ });
  const save = page.getByRole('button', { name: 'Зберегти', exact: true });
  const nameUk = page.getByLabel('Назва українською');
  const nameEn = page.getByLabel('Назва англійською').first();
  await hydrated(save);

  // The name, the description, and a row's name and value.
  await expect(english).toHaveText(/4 без перекладу/);
  await expect(nameUk).toBeVisible();
  await expect(nameEn).toBeHidden();
  await nameUk.fill(`Батист білий ${code}`);

  await english.click();
  await expect(nameUk).toBeHidden();
  await expect(
    page.getByText(`Українською: Батист білий ${code}`).filter({ visible: true }),
  ).toBeVisible();
  await page.getByText('Показати українською').filter({ visible: true }).click();
  await expect(page.getByRole('strong').filter({ visible: true })).toHaveText('легкий');
  // What has no language is there in both.
  await page.getByLabel('Ширина, см').fill('150');
  await nameEn.fill(`Batiste ${code}`);
  await expect(english).toHaveText(/3 без перекладу/);
  const row = page.getByRole('group', { name: 'Характеристика 1' });
  await row.getByLabel('Значення англійською').fill('plain');
  await expect(english).toHaveText(/2 без перекладу/);
  // The switch stays in view at the end of the form.
  await expect(languages).toBeInViewport();
  await checkAccessibility(page, testInfo, 'a product in English');

  // Refused for a text that is not shown now.
  await row.getByLabel('Назва англійською').fill('Weave');
  await ukrainian.click();
  await nameUk.fill('');
  await english.click();
  await save.click();
  await expect(ukrainian).toHaveText(/є помилка/);
  await expect(ukrainian).toHaveAttribute('aria-pressed', 'true');
  await expect(nameUk).toBeFocused();
  await expect(page.getByText('Введіть назву.')).toBeInViewport();

  await nameUk.fill(`Батист ${code}`);
  await russian.click();
  await expect(nameEn).toBeHidden();
  await expect(russian).toHaveText(/4 без перекладу/);
  await page.getByLabel('Назва російською').first().fill(`Батист тонкий ${code}`);
  await row.getByLabel('Значення російською').fill('полотняное');
  await checkAccessibility(page, testInfo, 'a product in Russian');
  await save.click();
  await expect(page.getByText('Збережено.')).toBeVisible();
  // Saved from the Russian tab, which stays open.
  await expect(russian).toHaveText(/2 без перекладу/);
  await expect(ukrainian).toHaveText('Українська');
  await expect(english).toHaveText(/1 без перекладу/);
  await page.reload();
  await expect(nameUk).toHaveValue(`Батист ${code}`);
  await hydrated(save);
  await english.click();
  await expect(nameEn).toHaveValue(`Batiste ${code}`);
  await expect(row.getByLabel('Назва англійською')).toHaveValue('Weave');
  await expect(row.getByLabel('Значення англійською')).toHaveValue('plain');
  await russian.click();
  await expect(page.getByLabel('Назва російською').first()).toHaveValue(`Батист тонкий ${code}`);
  await expect(row.getByLabel('Значення російською')).toHaveValue('полотняное');
  await context.close();
});

test('categories and templates have the same switch', async ({ browser, staff }, testInfo) => {
  const code = randomBytes(3).toString('hex');
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  const ukrainian = page.getByRole('button', { name: /^Українська/ });
  const english = page.getByRole('button', { name: /^Англійська/ });

  await page.goto('/categories/new');
  const create = page.getByRole('button', { name: 'Створити категорію' });
  await hydrated(create);
  await english.click();
  await page.getByLabel('Назва англійською').fill('Batiste');
  await create.click();
  // The Ukrainian name is missing: it is shown, and gets the focus.
  await expect(ukrainian).toHaveText(/є помилка/);
  await expect(page.getByLabel('Назва українською')).toBeFocused();
  await english.click();
  await expect(page.getByLabel('Назва англійською')).toHaveValue('Batiste');
  await checkAccessibility(page, testInfo, 'a new category in English');

  await page.goto('/products/templates');
  const add = page.getByRole('button', { name: 'Додати шаблон' });
  await hydrated(add);
  await add.click();
  await page.getByLabel('Назва шаблону').fill(`Мови ${code}`);
  await english.click();
  await page.getByRole('button', { name: 'Зберегти шаблон' }).click();
  await expect(page.getByText('Додайте хоча б одне поле.')).toBeVisible();
  await expect(ukrainian).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Назва поля').fill('Країна');
  await expect(english).toHaveText(/1 без перекладу/);
  await english.click();
  await expect(page.getByText('Українською: Країна').filter({ visible: true })).toBeVisible();
  await page.getByLabel('Назва англійською').fill('Country');
  await expect(english).toHaveText('Англійська');
  await page.getByRole('button', { name: 'Зберегти шаблон' }).click();
  const change = page.getByRole('button', { name: `Змінити шаблон «Мови ${code}»` });
  await expect(change).toBeVisible();
  await page.getByRole('button', { name: `Видалити шаблон «Мови ${code}»` }).click();
  await page.getByRole('button', { name: 'Так, видалити' }).click();
  await expect(change).toHaveCount(0);
  await context.close();
});
