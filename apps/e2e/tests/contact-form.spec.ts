import { checkAccessibility, emailText, expect, hydrated, test, uniqueEmail } from './shop.js';

/** The support address of the stack: Mailpit's default (`DEV_SUPPORT_EMAIL`). */
const SUPPORT = 'support@shop.localhost';

test('a visitor writes to the shop from the contacts page, and staff get the email', async ({
  page,
}, testInfo) => {
  const email = uniqueEmail();
  // Unique, so the email found is this test's.
  const name = `Олена ${email.slice(4, 12)}`;
  await page.goto('/contacts');
  const send = page.getByRole('button', { name: 'Надіслати' });
  await hydrated(send);

  await page.getByLabel("Ім'я").fill(name);
  await page.getByLabel('Електронна пошта').fill('olena');
  await page.getByLabel('Номер замовлення').fill('№100123');
  await page.getByLabel('Повідомлення', { exact: true }).fill('Добрий день!\nЧи є синій льон?');
  await send.click();
  await expect(page.getByText('Перевірте адресу пошти.')).toBeVisible();
  await checkAccessibility(page, testInfo, 'the contact form with a mistake');
  // A mistake in one field does not empty the others.
  await expect(page.getByLabel('Повідомлення', { exact: true })).toHaveValue(
    'Добрий день!\nЧи є синій льон?',
  );

  await page.getByLabel('Електронна пошта').fill(email);
  // The connection drops: everything stays for another try.
  await page.route('**/contacts', (route) => route.abort());
  await send.click();
  await expect(page.getByText('Відповідь не надійшла.')).toBeVisible();
  await expect(page.getByLabel('Електронна пошта')).toHaveValue(email);
  await expect(page.getByLabel('Повідомлення', { exact: true })).toHaveValue(
    'Добрий день!\nЧи є синій льон?',
  );
  await page.unroute('**/contacts');
  await send.click();
  const thanks = page.getByText('Дякуємо! Ми відповімо на вашу пошту.');
  await expect(thanks).toBeVisible();
  await expect(page.getByRole('status').filter({ has: thanks })).toBeFocused();
  await checkAccessibility(page, testInfo, 'the contacts page after sending');

  const text = await emailText(SUPPORT, `Повідомлення з сайту: ${name}`);
  expect(text).toContain(`Пошта: ${email}`);
  expect(text).toContain('№100123');
  expect(text).toContain('Чи є синій льон?');
});

test('the contact form works without scripts', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/contacts');
  await page.getByLabel('Електронна пошта').fill('olena');
  await page.getByLabel('Повідомлення', { exact: true }).fill('Чи є синій льон?');
  await page.getByRole('button', { name: 'Надіслати' }).click();
  await expect(page.getByText('Перевірте адресу пошти.')).toBeVisible();
  await expect(page.getByLabel('Повідомлення', { exact: true })).toHaveValue('Чи є синій льон?');
  await context.close();
});
