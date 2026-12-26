import { checkAccessibility, expect, hydrated } from '../shop.js';
import { account, idOf, test } from './admin.js';

test("an administrator deletes a customer's account (#597)", async ({
  browser,
  administrator,
}, testInfo) => {
  const customer = await account('customer');
  const id = idOf(`SELECT id FROM users WHERE email = '${customer.email}';`);
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  await page.goto(`/users/${id}`);
  const open = page.getByText('Видалити обліковий запис', { exact: true });
  const confirm = page.getByRole('button', { name: 'Так, видалити назавжди' });
  await open.click();
  await hydrated(confirm);
  await checkAccessibility(page, testInfo, '/users/[id] (delete)');

  await page.getByLabel('Пошта покупця').fill('someone-else@example.com');
  await confirm.click();
  await expect(page.getByText(/Це не пошта цього покупця/)).toBeVisible();

  await page.getByLabel('Пошта покупця').fill(customer.email);
  await confirm.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Видалений покупець');
  await expect(page.getByText('Обліковий запис видалено.', { exact: true })).toBeVisible();
  await expect(page.getByText(customer.email)).toHaveCount(0);
  await checkAccessibility(page, testInfo, '/users/[id] (deleted)');
  await context.close();
});
