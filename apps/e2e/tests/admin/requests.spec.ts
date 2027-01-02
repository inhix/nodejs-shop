import { randomBytes } from 'node:crypto';

import { API } from '../../stack/stack-config.js';
import { checkAccessibility, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

test('a message from the shop is taken, answered by a colleague and finished (#820)', async ({
  browser,
  staff,
  administrator,
}, testInfo) => {
  const name = `Олена ${randomBytes(4).toString('hex')}`;
  const sent = await fetch(`${API}/store/support-messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name,
      email: 'olena@example.com',
      message: 'Добрий день!\nЧи є цей льон у синьому кольорі?',
      locale: 'uk',
    }),
  });
  expect(sent.status).toBe(204);
  const mine = await browser.newContext({ storageState: staff });
  const page = await mine.newPage();
  await page.goto('/');
  await page.getByRole('link', { name: /Звернення, які ще ніхто не взяв/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Звернення' })).toBeVisible();
  await page.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
  await expect(page.getByText('Чи є цей льон у синьому кольорі?')).toBeVisible();
  await checkAccessibility(page, testInfo, 'a request');

  // A colleague has the same page open, and is slower.
  const theirs = await browser.newContext({ storageState: administrator });
  const colleague = await theirs.newPage();
  await colleague.goto(page.url());
  const slower = colleague.getByRole('button', { name: 'Взяти', exact: true });
  await hydrated(slower);

  const take = page.getByRole('button', { name: 'Взяти', exact: true });
  await hydrated(take);
  await take.click();
  await expect(page.getByRole('button', { name: 'Повернути в чергу' })).toBeVisible();

  await slower.click();
  await expect(colleague.getByText(/Колега вже/)).toBeVisible();
  const over = colleague.getByRole('button', { name: 'Взяти собі' });
  await over.click();
  const finish = colleague.getByRole('button', { name: 'Готово' });
  await finish.click();
  await expect(colleague.getByRole('button', { name: 'Відкрити знову' })).toBeVisible();

  await colleague.goto('/requests');
  await expect(colleague.getByRole('link', { name })).toHaveCount(0);
  await colleague.getByRole('link', { name: 'Готові' }).click();
  await expect(colleague.getByRole('link', { name })).toBeVisible();
  await checkAccessibility(colleague, testInfo, 'the finished requests');
  await theirs.close();
  await mine.close();
});

test('an administrator sets the opening hours (#820)', async ({
  browser,
  administrator,
}, testInfo) => {
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  await page.goto('/settings');
  const form = page.getByRole('region', { name: "Коли магазин на зв'язку" });
  const save = form.getByRole('button', { name: 'Зберегти графік' });
  await hydrated(save);
  const monday = form.getByRole('checkbox', { name: 'Понеділок' });
  await monday.check();
  await form.getByLabel('Понеділок: початок').fill('18:00');
  await form.getByLabel('Понеділок: кінець').fill('10:00');
  await save.click();
  await expect(form.getByText('Кінець має бути пізніше за початок.')).toBeVisible();
  // What was typed stays, with its mistake marked.
  await expect(monday).toBeChecked();
  await expect(form.getByLabel('Понеділок: початок')).toHaveValue('18:00');
  await checkAccessibility(page, testInfo, 'the opening hours with a mistake');

  await form.getByLabel('Понеділок: початок').fill('10:00');
  await form.getByLabel('Понеділок: кінець').fill('18:00');
  await form.getByLabel('Вихідні та відпустка').fill('01.08.2027 – 14.08.2027');
  await save.click();
  await expect(form.getByText('Графік збережено.')).toBeVisible();
  await page.reload();
  await expect(monday).toBeChecked();
  await expect(form.getByLabel('Понеділок: кінець')).toHaveValue('18:00');
  await expect(form.getByLabel('Вихідні та відпустка')).toHaveValue('01.08.2027 – 14.08.2027');
  await context.close();
});
