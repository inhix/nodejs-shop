import { expect, hydrated } from '../shop.js';
import { test } from './admin.js';

test('an administrator sets the shop’s links (#685)', async ({ browser, administrator }) => {
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  await page.goto('/settings');
  const save = page.getByRole('button', { name: 'Зберегти', exact: true });
  await hydrated(save);
  const telegram = page.getByLabel('Telegram', { exact: true });
  const instagram = page.getByLabel('Instagram', { exact: true });

  await telegram.fill('@shop_name');
  await instagram.fill('https://evil.example/shop');
  await save.click();
  await expect(page.getByText('Нічого не збережено.')).toBeVisible();
  await expect(instagram).toHaveAttribute('aria-invalid', 'true');

  await instagram.fill('instagram.com/shop?igsh=1');
  await expect(page.getByRole('link', { name: 'Перевірити посилання: Instagram' })).toHaveAttribute(
    'href',
    'https://www.instagram.com/shop',
  );
  await page.getByLabel('Показувати в магазині: Instagram').uncheck();
  // The keyboard stays on the button while its row moves.
  const lower = page.getByRole('button', { name: 'Нижче: Instagram' });
  await lower.press('Enter');
  await expect(lower).toBeFocused();
  await save.click();
  await expect(page.getByText('Збережено.', { exact: true })).toBeVisible();

  // As stored, in the new order, also after opening the page again.
  await page.reload();
  await expect(telegram).toHaveValue('shop_name');
  await expect(instagram).toHaveValue('https://www.instagram.com/shop');
  await expect(page.getByLabel('Показувати в магазині: Instagram')).not.toBeChecked();
  await expect(page.getByRole('main').getByRole('textbox').first()).toHaveValue(
    'https://www.instagram.com/shop',
  );
  await context.close();
});

test('other staff cannot open the settings', async ({ browser, staff }) => {
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto('/settings');
  await expect(page.getByText('Цей розділ доступний лише адміністраторам.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Налаштування' })).toHaveCount(0);
  await context.close();
});
