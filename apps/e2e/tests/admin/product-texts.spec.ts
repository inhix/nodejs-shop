import { checkAccessibility, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

test('the helper suggests a description and its translation, and only saving keeps them', async ({
  browser,
  staff,
}, testInfo) => {
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto('/products?q=E2E-FAB-07');
  await page
    .getByRole('main')
    .getByRole('link', { name: /Тканина/ })
    .first()
    .click();
  const ukrainian = page.getByRole('textbox', { name: 'Опис українською' });
  const english = page.getByRole('textbox', { name: 'Опис англійською' });
  const writing = page.getByRole('group', { name: 'Допомога з описом' });
  const translating = page.getByRole('group', { name: 'Допомога з перекладом' });
  await hydrated(writing.getByRole('button', { name: 'Написати опис' }));
  const before = await ukrainian.innerText();

  // Enter writes; in any other field it would save the form.
  await writing.getByLabel('Що варто сказати в описі').fill('підійде для штор');
  await page.keyboard.press('Enter');
  await expect(writing).toContainText('підійде для штор.');
  await expect(ukrainian).toHaveText(before, { useInnerText: true });
  await checkAccessibility(page, testInfo, 'a suggested description');
  await writing.getByRole('button', { name: 'Скасувати' }).click();
  await expect(writing.getByRole('button', { name: 'Вставити' })).toBeHidden();
  await expect(ukrainian).toHaveText(before, { useInnerText: true });

  await writing.getByRole('button', { name: 'Написати опис' }).click();
  await writing.getByRole('button', { name: 'Вставити' }).click();
  await expect(ukrainian).toHaveText(/підійде для штор/);
  await expect(ukrainian).toBeFocused();

  await page.getByRole('button', { name: /^Англійська/ }).click();
  await translating.getByRole('button', { name: 'Перекласти з української' }).click();
  await translating.getByRole('button', { name: 'Вставити' }).click();
  await expect(page.getByLabel('Назва англійською')).toHaveValue(/^In English: Тканина/);
  await expect(english).toHaveText(/^In English: .*підійде для штор/s);
  // The same help in the Russian tab, into its own fields.
  await page.getByRole('button', { name: /^Російська/ }).click();
  await translating.getByRole('button', { name: 'Перекласти з української' }).click();
  await translating.getByRole('button', { name: 'Вставити' }).click();
  await expect(page.getByLabel('Назва російською')).toHaveValue(/^По-русски: Тканина/);

  await page.getByRole('button', { name: 'Зберегти', exact: true }).click();
  await expect(page.getByText('Збережено.').first()).toBeVisible();
  await page.reload();
  await expect(ukrainian).toHaveText(/підійде для штор/);
  await hydrated(page.getByRole('button', { name: /^Англійська/ }));
  await page.getByRole('button', { name: /^Англійська/ }).click();
  await expect(english).toHaveText(/підійде для штор/);
  await context.close();
});
