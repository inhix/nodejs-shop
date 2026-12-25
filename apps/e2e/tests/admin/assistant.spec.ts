import type { Page } from '@playwright/test';

import { checkAccessibility, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

async function openHelper(page: Page) {
  const button = page.getByRole('button', { name: 'Помічник', exact: true });
  await hydrated(button);
  await button.click();
  await expect(page.getByLabel('Ваше запитання')).toBeFocused();
}

test('staff ask the helper and follow its steps on other pages', async ({
  browser,
  staff,
}, testInfo) => {
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto('/orders');
  await openHelper(page);
  await checkAccessibility(page, testInfo, 'the helper');
  // On a laptop the page beside it uses its narrow layout: nothing is under the chat.
  const show = await page.getByRole('button', { name: 'Показати', exact: true }).boundingBox();
  const chat = await page.getByRole('complementary', { name: 'Помічник' }).boundingBox();
  expect((show?.x ?? 0) + (show?.width ?? 0)).toBeLessThan(chat?.x ?? 0);

  await page.getByLabel('Ваше запитання').fill('як мені роздрукувати наклейки');
  await page.keyboard.press('Enter');
  const talk = page.getByRole('log');
  await expect(talk).toContainText('Готові до відправлення');
  await expect(talk).toHaveAttribute('aria-busy', 'false');
  await expect(talk.getByRole('listitem').first()).toBeVisible();
  await checkAccessibility(page, testInfo, 'an answer of the helper');

  // Its link opens the page beside the chat, and the conversation stays.
  await talk.getByRole('link', { name: 'Як роздрукувати наклейки?' }).click();
  await expect(page).toHaveURL(/\/help\/waybills#print$/);
  await expect(talk).toContainText('Готові до відправлення');

  await page.getByRole('button', { name: 'Нова розмова' }).click();
  await expect(talk).not.toContainText('Готові до відправлення');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Помічник', exact: true })).toBeFocused();
  await context.close();
});

test('the helper on a phone @phone', async ({ browser, staff, contextOptions }, testInfo) => {
  const context = await browser.newContext({ ...contextOptions, storageState: staff });
  const page = await context.newPage();
  await page.goto('/orders');
  await openHelper(page);
  await checkAccessibility(page, testInfo, 'the helper on a phone');
  await page.getByRole('button', { name: 'Надійшло нове замовлення. Що далі?' }).click();
  // The chat covers a phone's screen, so a link closes it to show the page.
  await page.getByRole('log').getByRole('link').last().click();
  await expect(page).toHaveURL(/\/help\/orders#process$/);
  await expect(page.getByRole('log')).toHaveCount(0);
  await openHelper(page);
  await expect(page.getByRole('log')).toContainText('Почати збирання');
  await context.close();
});

test('an administrator checks a drafted request and sends it to the developer', async ({
  browser,
  administrator,
}, testInfo) => {
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  await page.goto('/orders');
  await openHelper(page);
  await page.getByLabel('Ваше запитання').fill('Ідея: продавати подарункові сертифікати');
  await page.keyboard.press('Enter');
  const form = page.getByRole('form', { name: 'Запит розробнику' });
  await expect(form.getByLabel('Ідея')).toBeChecked();
  await expect(form.getByLabel('Коротко')).toHaveValue('продавати подарункові сертифікати');
  // The words from the chat go along only when the administrator adds them.
  const words = form.getByLabel('Додати мої слова з цієї розмови');
  await expect(words).not.toBeChecked();
  await words.check();
  await expect(form.getByLabel('Що ви писали помічникові')).toHaveValue(/сертифікати/);
  await checkAccessibility(page, testInfo, 'a drafted request');

  await form.getByLabel('Коротко').fill('Подарункові сертифікати');
  await expect(form.getByText('Ви змінили текст')).toBeVisible();
  await words.uncheck();
  await form.getByRole('button', { name: 'Надіслати' }).click();
  await expect(page.getByText(/Запит №\d+ надіслано/)).toBeFocused();
  await expect(form).toHaveCount(0);

  const address = await page
    .getByRole('link', { name: 'Переглянути на GitHub' })
    .getAttribute('href');
  const issue = await (await page.request.get(address ?? '')).text();
  expect(issue).toContain('Подарункові сертифікати\n[staff-idea]');
  expect(issue).not.toContain('Як про це написали в чаті');
  expect(issue).not.toContain('In English');
  await context.close();
});

test('the helper looks up a product and the order on the screen', async ({
  browser,
  staff,
}, testInfo) => {
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  const talk = page.getByRole('log');
  const ask = async (question: string) => {
    await page.getByLabel('Ваше запитання').fill(question);
    await page.keyboard.press('Enter');
  };
  await page.goto('/orders?view=all');
  await page
    .getByRole('main')
    .getByRole('link', { name: /^№\d+$/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/orders\/[\da-f-]{36}/);
  const title = await page.getByRole('heading', { level: 1 }).textContent();
  await openHelper(page);
  await ask('Це замовлення');
  await expect(talk).toContainText(title ?? 'no title');
  await expect(talk).toContainText('Кнопки, які зараз є для цього замовлення');
  await checkAccessibility(page, testInfo, 'an order in the helper');

  await ask('Товар: E2E-FAB-01');
  await expect(talk).toContainText('можна продати');
  await talk.getByRole('link', { name: 'відкрити' }).last().click();
  await expect(page).toHaveURL(/\/products\/[\da-f-]{36}$/);
  await expect(talk).toContainText('можна продати');
  await context.close();
});
