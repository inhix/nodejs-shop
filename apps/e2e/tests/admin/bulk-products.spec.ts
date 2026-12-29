import { randomBytes } from 'node:crypto';

import type { Page } from '@playwright/test';

import { checkAccessibility, expect, hydrated } from '../shop.js';
import { choose, test } from './admin.js';

test('staff change several products at once, look first, and take it back (#725)', async ({
  browser,
  staff,
}, testInfo) => {
  const code = randomBytes(3).toString('hex');
  const names = [`Саржа ${code}`, `Поплін ${code}`, `Твід ${code}`] as const;
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  for (const [index, name] of names.entries()) {
    await draft(page, name, ['239', '300', '5'][index] ?? '');
  }

  const list = `/products?q=${code}`;
  await page.goto(list);
  const all = page.getByLabel('Усі на сторінці');
  await hydrated(all);
  await all.check();
  await expect(page.getByText('Вибрано: 3')).toBeVisible();
  await page.getByRole('checkbox', { name: `Вибрати «${names[1]}»` }).uncheck();
  await page.getByRole('checkbox', { name: `Вибрати «${names[1]}»` }).check();
  await checkAccessibility(page, testInfo, 'the list with chosen products');
  await page.getByRole('button', { name: 'Змінити вибрані' }).click();

  // The prices, 10% up: a mistake first, then a look.
  await expect(page.getByRole('heading', { name: 'Змінити 3 товари' })).toBeFocused();
  await choose(page.getByLabel('Що змінити'), 'Ціну');
  const show = page.getByRole('button', { name: 'Показати зміни' });
  const percent = page.getByLabel('Відсоток, %');
  await show.click();
  await expect(percent).toBeFocused();
  await percent.fill('10');
  await show.click();
  await expect(page.getByRole('heading', { name: 'Перевірте зміни' })).toBeFocused();
  const row = (name: string) => page.getByRole('listitem').filter({ hasText: name });
  await expect(row(names[0])).toContainText(/239,00.*263,00/);
  await expect(row(names[1])).toContainText(/300,00.*330,00/);
  await checkAccessibility(page, testInfo, 'the changes before they are saved');

  // Another number: the old look is gone until asked for again.
  await percent.fill('20');
  await expect(row(names[0])).toHaveCount(0);
  await show.click();
  await expect(row(names[0])).toContainText(/239,00.*287,00/);
  await row(names[2]).getByRole('checkbox').uncheck();

  // A colleague changes one of them meanwhile.
  const colleague = await context.newPage();
  await colleague.goto(list);
  await colleague.getByRole('link', { name: names[1] }).click();
  const change = colleague.getByRole('button', { name: /^Змінити E2E-/ });
  await hydrated(change);
  await change.click();
  await colleague.getByLabel('Ціна за метр, ₴').fill('310');
  await colleague.getByRole('button', { name: 'Зберегти варіант' }).click();
  await expect(colleague.getByText('310,00').first()).toBeVisible();
  await colleague.close();

  await page.getByRole('button', { name: 'Змінити 2 товари' }).click();
  await expect(page.getByRole('heading', { name: 'Готово' })).toBeFocused();
  await expect(page.getByText('Змінено товарів: 1.', { exact: true })).toBeVisible();
  await expect(row(names[1])).toContainText('його щойно змінив хтось інший');
  await checkAccessibility(page, testInfo, 'the result of a bulk change');
  await page.getByRole('button', { name: 'Повернути, як було' }).click();
  await expect(page.getByRole('heading', { name: 'Повернули, як було' })).toBeFocused();
  await expect(page.getByText('Повернуто товарів: 1.')).toBeVisible();
  await page.getByRole('button', { name: 'До списку товарів' }).click();
  const listed = (name: string) => page.getByRole('row').filter({ hasText: name });
  await expect(listed(names[0])).toContainText('239,00');
  await expect(listed(names[1])).toContainText('310,00');
  await expect(listed(names[2])).toContainText('5,00');

  // A sale for all three (#752): it ends by itself, so it needs its days.
  await all.check();
  await page.getByRole('button', { name: 'Змінити вибрані' }).click();
  await choose(page.getByLabel('Що змінити'), 'Знижку');
  await page.getByLabel('Відсоток, %').fill('20');
  await show.click();
  await expect(page.getByText('Виберіть перший день.')).toBeVisible();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format();
  await page.getByLabel('Перший день').fill(today);
  await page.getByLabel('Останній день').fill(today);
  await show.click();
  await expect(row(names[0])).toContainText(/239,00.*191,00\s₴\/м зі знижкою/);
  await checkAccessibility(page, testInfo, 'the sales before they are saved');
  await page.getByRole('button', { name: 'Змінити 3 товари' }).click();
  await expect(page.getByText('Змінено товарів: 3.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Повернути, як було' }).click();
  await expect(page.getByText('Повернуто товарів: 3.')).toBeVisible();
  await page.getByRole('button', { name: 'До списку товарів' }).click();

  // The result stays when the change empties the list it came from.
  await page.goto(`${list}&status=draft`);
  await hydrated(all);
  await all.check();
  await page.getByRole('button', { name: 'Змінити вибрані' }).click();
  await choose(page.getByLabel('Новий статус'), 'В архіві');
  await show.click();
  await expect(row(names[0])).toContainText(/Чернетка.*В архіві/);
  await page.getByRole('button', { name: 'Змінити 3 товари' }).click();
  await expect(page.getByText('Змінено товарів: 3.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'До списку товарів' }).click();
  await expect(page.getByText('Нічого не знайдено.')).toBeVisible();
  await context.close();
});

test('staff see and find the products without a Russian name (#775)', async ({
  browser,
  staff,
}, testInfo) => {
  const code = randomBytes(3).toString('hex');
  const name = `Муслін ${code}`;
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await draft(page, name, '180');
  const product = page.url();

  // The table and the cards of a phone are both on the page.
  const badge = (text: string) => page.getByText(text, { exact: true }).filter({ visible: true });
  await page.goto(`/products?q=${code}`);
  await expect(badge('Без перекладу: EN, RU')).toBeVisible();
  const show = page.getByRole('button', { name: 'Показати', exact: true });
  await hydrated(show);
  await choose(page.getByLabel('Переклад'), 'Без російської назви');
  await show.click();
  await expect(page).toHaveURL(/untranslated=ru/);
  const found = page.getByRole('link', { name }).filter({ visible: true });
  await expect(found).toBeVisible();
  await checkAccessibility(page, testInfo, 'products without a Russian name');

  await page.goto(product);
  const save = page.getByRole('button', { name: 'Зберегти', exact: true });
  await hydrated(save);
  await page
    .getByRole('button', { name: /^Російська/ })
    .first()
    .click();
  await page.getByLabel('Назва російською').first().fill(`Муслин ${code}`);
  await save.click();
  await expect(page.getByText('Збережено.').first()).toBeVisible();
  await page.goto(`/products?q=${code}`);
  await expect(badge('Без перекладу: EN')).toBeVisible();
  await page.goto(`/products?q=${code}&untranslated=ru`);
  await expect(page.getByText(/^Нічого не знайдено/)).toBeVisible();
  await context.close();
});

async function draft(page: Page, name: string, price: string): Promise<void> {
  await page.goto('/products/new');
  const create = page.getByRole('button', { name: 'Створити чернетку' });
  await hydrated(create);
  await page.getByLabel('Назва українською').fill(name);
  await choose(page.getByLabel('Категорія'), 'Тканини');
  await choose(page.getByLabel('Як продається'), 'На метри (тканина)');
  await page.getByLabel('Артикул').fill(`E2E-B-${randomBytes(4).toString('hex').toUpperCase()}`);
  await page.getByLabel('Ціна, ₴').fill(price);
  await create.click();
  await expect(page.getByText('Чернетку створено.')).toBeVisible();
}
