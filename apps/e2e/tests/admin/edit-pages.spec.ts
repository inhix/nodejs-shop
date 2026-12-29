import { STOREFRONT } from '../../stack/stack-config.js';
import { checkAccessibility, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

test('an administrator edits a page, then brings its first text back (#734)', async ({
  browser,
  administrator,
}, testInfo) => {
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  const shop = await context.newPage();
  await page.goto('/pages');
  await page.getByRole('link', { name: 'Повернення та обмін' }).click();
  const save = page.getByRole('button', { name: 'Зберегти сторінку' });
  await hydrated(save);
  const title = page.getByLabel('Заголовок сторінки').filter({ visible: true });
  await expect(title).toHaveValue('Повернення прикладу');
  await expect(page.getByText('Цю сторінку ще не змінювали.')).toBeVisible();

  const shows = async (text: string) => {
    await expect(async () => {
      await shop.goto(`${STOREFRONT}/returns`);
      await expect(shop.getByRole('heading', { level: 1 })).toHaveText(text, { timeout: 500 });
    }).toPass({ timeout: 15_000, intervals: [500] });
  };

  // Emptied: refused in place, with nothing sent.
  await title.fill('');
  await save.click();
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await title.fill('Нові повернення');
  const text = page.getByRole('textbox', { name: 'Текст', exact: true }).filter({ visible: true });
  await text.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Телефон: ');
  await page.getByLabel('Вставити дані магазину: Текст').filter({ visible: true }).click();
  await page.getByRole('menuitem', { name: 'Назва продавця' }).click();
  // The words go where the cursor was, and typing goes on after them.
  await expect(text).toBeFocused();
  await page.keyboard.type('!');
  await save.click();
  await expect(page.getByText('Збережено. Покупці вже бачать нову версію.')).toBeVisible();
  await shows('Нові повернення');
  await expect(shop.getByText('Телефон: ФОП Приклад & Ко!')).toBeVisible();

  // The English text is older than the Ukrainian one now, until somebody says it still fits.
  const languages = page.getByRole('group', { name: 'Мова текстів' });
  await languages.getByRole('button', { name: /Англійська/ }).click();
  const checked = page.getByLabel('Переклад підходить, змінювати не треба');
  await checked.filter({ visible: true }).check();
  await checkAccessibility(page, testInfo, 'a page with an outdated translation');
  await save.click();
  await expect(checked).toHaveCount(0);

  const first = page.getByRole('listitem').filter({ hasText: 'Початковий текст' });
  await first.getByRole('link', { name: 'Переглянути' }).click();
  await expect(first.getByText('Повернення прикладу')).toBeVisible();
  await checkAccessibility(page, testInfo, 'an earlier version of a page');
  await first.getByRole('button', { name: 'Повернути цю версію' }).click();
  await expect(page.getByText('Попередню версію повернуто.')).toBeVisible();
  // The form starts anew, in Ukrainian.
  await expect(title).toHaveValue('Повернення прикладу');
  await shows('Повернення прикладу');

  // Looking at another version keeps what is typed.
  await title.fill('Ще один заголовок');
  await page.getByRole('link', { name: 'Переглянути' }).first().click();
  await expect(page).toHaveURL(/version=\d+/);
  await expect(page.getByRole('link', { name: 'Згорнути' })).toBeVisible();
  await expect(title).toHaveValue('Ще один заголовок');
  await context.close();
});

test('an administrator changes the shop’s phone for every page (#734)', async ({
  browser,
  administrator,
}) => {
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  await page.goto('/pages/contacts');
  const save = page.getByRole('button', { name: 'Зберегти контакти' });
  await hydrated(save);
  await page.getByLabel('Телефон', { exact: true }).fill('123');
  await page.getByLabel('Пошта', { exact: true }).fill('shop@example.com');
  await page.getByLabel('Графік роботи українською').fill('Щодня 10:00–19:00');
  await save.click();
  await expect(page.getByText('Впишіть український номер')).toBeVisible();
  await page.getByLabel('Телефон', { exact: true }).fill('(044) 123-45-67');
  await save.click();
  await expect(page.getByLabel('Телефон', { exact: true })).toHaveValue('+380441234567');
  await context.close();
});

test('other staff cannot open the pages', async ({ browser, staff }) => {
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto('/pages/offer');
  await expect(page.getByText('Цей розділ доступний лише адміністраторам.')).toBeVisible();
  await context.close();
});
