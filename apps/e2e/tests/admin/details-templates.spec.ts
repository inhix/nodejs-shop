import { randomBytes } from 'node:crypto';

import { checkAccessibility, expect, hydrated } from '../shop.js';
import { choose, test } from './admin.js';

test('details start from a template or another product, and only filled fields are saved', async ({
  browser,
  staff,
}, testInfo) => {
  const code = randomBytes(3).toString('hex');
  const template = `Шаблон ${code}`;
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();

  const startDraft = async (name: string, withTemplate: boolean) => {
    await page.goto('/products/new');
    const create = page.getByRole('button', { name: 'Створити чернетку' });
    await hydrated(create);
    await page.getByLabel('Назва українською').fill(name);
    await choose(page.getByLabel('Категорія'), 'Тканини');
    await choose(page.getByLabel('Як продається'), 'На метри (тканина)');
    await page.getByLabel('Артикул').fill(`E2E-T-${randomBytes(4).toString('hex').toUpperCase()}`);
    await page.getByLabel('Ціна, ₴').fill('100');
    if (withTemplate) {
      await choose(page.getByLabel('Шаблон характеристик'), template);
    }
    await create.click();
    await expect(page.getByText('Чернетку створено.')).toBeVisible();
  };
  const row = (number: number) =>
    page.getByRole('group', { name: `Характеристика ${String(number)}`, exact: true });
  const cell = (number: number, name: string) => row(number).getByLabel(name, { exact: true });
  const save = page.getByRole('button', { name: 'Зберегти', exact: true });
  const saved = page.getByText('Збережено.');

  // A template on its own page.
  await page.goto('/products/templates');
  const add = page.getByRole('button', { name: 'Додати шаблон' });
  await hydrated(add);
  await add.click();
  await page.getByLabel('Назва шаблону').fill(template);
  await page.getByLabel('Назва поля').fill('Плетіння');
  await page.getByRole('button', { name: 'Додати поле' }).click();
  await page.getByLabel('Назва поля').nth(1).fill('Країна');
  await checkAccessibility(page, testInfo, 'the templates');
  await page.getByRole('button', { name: 'Зберегти шаблон' }).click();
  await expect(page.getByText('Плетіння, Країна').first()).toBeVisible();
  const templateName = page.getByLabel('Назва шаблону');
  await expect(templateName).toHaveValue('');
  await expect(page.getByLabel('Назва поля')).toHaveCount(1);
  await expect(page.getByLabel('Назва поля')).toHaveValue('');

  // A colleague adds one meanwhile: a refused form still says why, with everything typed.
  const other = await context.newPage();
  await other.goto('/products/templates');
  const otherAdd = other.getByRole('button', { name: 'Додати шаблон' });
  await hydrated(otherAdd);
  await otherAdd.click();
  await other.getByLabel('Назва шаблону').fill(`${template} 3`);
  await other.getByLabel('Назва поля').fill('Догляд');
  await other.getByRole('button', { name: 'Зберегти шаблон' }).click();
  await expect(other.getByText(`${template} 3`)).toBeVisible();
  await other.close();
  await templateName.fill(template);
  await page.getByLabel('Назва поля').fill('Відтінок');
  await page.getByRole('button', { name: 'Зберегти шаблон' }).click();
  await expect(page.getByText(`${template} 3`)).toBeVisible();
  await expect(page.getByText('Шаблон із такою назвою вже є.')).toBeVisible();
  await expect(templateName).toHaveValue(template);
  await expect(page.getByLabel('Назва поля')).toHaveValue('Відтінок');

  // A new product has its fields at once; the one left empty is not saved.
  const first = `Саржа ${code}`;
  await startDraft(first, true);
  await expect(cell(1, 'Назва')).toHaveValue('Плетіння');
  await expect(cell(2, 'Назва')).toHaveValue('Країна');
  await cell(1, 'Значення').fill('саржеве');
  await page.getByLabel('Ширина, см').fill('155');
  await save.click();
  await expect(saved).toBeVisible();
  await page.goto(page.url().split('?')[0] ?? '');
  await expect(cell(1, 'Значення')).toHaveValue('саржеве');
  await expect(row(2)).toHaveCount(0);

  // Another product takes the values, and can go back.
  await startDraft(`Рогожка ${code}`, false);
  await page.getByLabel('Ширина, см').fill('140');
  await page.getByRole('button', { name: 'Скопіювати з іншого товару' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Назва або артикул товару').fill(first);
  // Enter looks for products; it does not save the product behind.
  await page.keyboard.press('Enter');
  const copy = dialog.getByRole('button', { name: `Поля зі значеннями: ${first}` });
  await expect(copy).toBeVisible();
  await expect(saved).toHaveCount(0);
  await checkAccessibility(page, testInfo, 'copying details');
  await copy.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Ширина, см')).toHaveValue('155');
  await expect(cell(1, 'Значення')).toHaveValue('саржеве');
  await page.getByRole('button', { name: 'Повернути, як було' }).click();
  await expect(page.getByLabel('Ширина, см')).toHaveValue('140');
  await expect(row(1)).toHaveCount(0);

  // A template's fields go beside what is typed, and a template is made of the form's fields.
  await choose(page.getByLabel('Додати поля з шаблону'), template);
  await page.getByRole('button', { name: 'Додати поля', exact: true }).click();
  await expect(page.getByText('Додано 2 поля.')).toBeVisible();
  await expect(page.getByLabel('Ширина, см')).toHaveValue('140');
  await cell(1, 'Значення').fill('полотняне');
  await page.getByRole('button', { name: 'Зберегти як шаблон' }).click();
  await dialog.getByLabel('Назва шаблону').fill(template);
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Шаблон із такою назвою вже є.')).toBeVisible();
  await dialog.getByLabel('Назва шаблону').fill(`${template} 2`);
  await dialog.getByRole('button', { name: 'Зберегти шаблон' }).click();
  await expect(page.getByText(`Шаблон «${template} 2» збережено.`)).toBeVisible();
  await expect(cell(1, 'Значення')).toHaveValue('полотняне');
  await save.click();
  await expect(saved).toBeVisible();
  await expect(cell(1, 'Значення')).toHaveValue('полотняне');

  // Deleting both leaves the products as they are.
  await page.goto('/products/templates');
  for (const name of [`${template} 3`, `${template} 2`, template]) {
    const remove = page.getByRole('button', { name: `Видалити шаблон «${name}»` });
    await hydrated(remove);
    await remove.click();
    await page.getByRole('button', { name: 'Так, видалити' }).click();
    await expect(remove).toHaveCount(0);
  }
  await page.goBack();
  await page.reload();
  await expect(cell(1, 'Значення')).toHaveValue('полотняне');
  await context.close();
});
