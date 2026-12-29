import { STOREFRONT } from '../../stack/stack-config.js';
import { checkAccessibility, expect, hydrated, stack } from '../shop.js';
import { test } from './admin.js';

test('an administrator sets the shop’s links, and customers see them at once (#685)', async ({
  browser,
  administrator,
}, testInfo) => {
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

  // Kept without the links: without the message to the shop it would stay so for five minutes.
  const product = `${STOREFRONT}/product/${stack().products.fabric}`;
  const visitor = await browser.newContext();
  const shop = await visitor.newPage();
  const footer = shop.getByRole('contentinfo');
  await shop.goto(product);
  await expect(footer.getByText('Публічна оферта')).toBeVisible();
  await expect(footer.getByRole('link', { name: 'Telegram' })).toHaveCount(0);

  await page.getByLabel('YouTube', { exact: true }).fill('https://www.youtube.com/@shop');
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
  const social = page.getByRole('region', { name: 'Соцмережі' });
  await expect(social.getByRole('textbox').first()).toHaveValue('https://www.instagram.com/shop');

  await expect(async () => {
    await shop.goto(product);
    await expect(footer.getByRole('link', { name: 'Telegram' })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000, intervals: [500] });
  await expect(footer.getByRole('link', { name: 'YouTube' })).toHaveAttribute('target', '_blank');
  await expect(footer.getByRole('link', { name: 'Instagram' })).toHaveCount(0);
  await expect(footer.getByRole('img', { name: 'Telegram' })).toBeVisible();
  const question = shop.getByRole('main').getByRole('link', { name: 'Telegram' });
  await expect(question).toHaveAttribute('href', /^https:\/\/t\.me\/shop_name\?text=/);
  await checkAccessibility(shop, testInfo, 'a product with the links');
  await shop.goto(`${STOREFRONT}/contacts`);
  await expect(shop.getByRole('link', { name: 'Написати у Telegram' })).toBeVisible();
  await checkAccessibility(shop, testInfo, 'the contacts page with the links');

  // A colleague saves first. Saving another form here, or a lost connection, leaves what is typed.
  const other = await context.newPage();
  await other.goto('/settings');
  const otherSave = other.getByRole('button', { name: 'Зберегти', exact: true });
  await hydrated(otherSave);
  await telegram.fill('@half_typed');
  await other.getByLabel('YouTube', { exact: true }).fill('https://www.youtube.com/@fabric');
  await otherSave.click();
  await expect(other.getByText('Збережено.', { exact: true })).toBeVisible();
  await other.close();
  await page.getByRole('button', { name: 'Зберегти мови' }).click();
  await expect(page.getByText('Мови збережено.')).toBeVisible();
  await expect(telegram).toHaveValue('@half_typed');
  await page.route('**/settings', (route) => route.abort());
  await save.click();
  await expect(page.getByText('Магазин не відповів.')).toBeVisible();
  await expect(telegram).toHaveValue('@half_typed');
  await page.unroute('**/settings');
  await save.click();
  await expect(page.getByText('Ці посилання щойно змінив хтось інший.')).toBeVisible();
  await page.reload();
  await expect(telegram).toHaveValue('shop_name');
  await visitor.close();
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
