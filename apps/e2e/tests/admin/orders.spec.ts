import { FAKE_NOVA_POSHTA, STOREFRONT } from '../../stack/stack-config.js';
import {
  addToCart,
  checkAccessibility,
  expect,
  fillCheckout,
  hydrated,
  placeOrder,
  stack,
  uniquePhone,
} from '../shop.js';
import { test } from './admin.js';

test('a cash on delivery order is packed, gets a printed waybill and is shipped', async ({
  browser,
  staff,
}, testInfo) => {
  // A browser of their own for each: the shop and the admin share `localhost`, so its cookies.
  const customer = await browser.newContext({ baseURL: STOREFRONT });
  const shop = await customer.newPage();
  await addToCart(shop, stack().products.sneakers);
  await fillCheckout(shop, {
    lastName: 'Коваль',
    firstName: 'Олена',
    email: 'olena@example.com',
    phone: uniquePhone(),
  });
  await shop.getByText('Додати коментар до замовлення').click();
  await shop.getByLabel('Коментар до замовлення').fill('Запакуйте як подарунок.');
  await placeOrder(shop, /Оплата при отриманні/);
  const placed = shop.getByRole('heading', { level: 1, name: /Замовлення №\d+/ });
  await expect(placed).toBeVisible();
  await expect(shop.getByText('Запакуйте як подарунок.')).toBeVisible();
  const number = (await placed.textContent())?.match(/№(\d+)/)?.[1] ?? 'missing';

  const office = await browser.newContext({ storageState: staff });
  const page = await office.newPage();
  await page.goto('/orders');
  const row = page.getByRole('row').filter({ hasText: `№${number}` });
  await expect(row.getByText('Є коментар покупця')).toBeVisible();
  await page.getByRole('link', { name: `№${number}` }).click();
  await expect(page.getByRole('region', { name: 'Коментар покупця' })).toContainText(
    'Запакуйте як подарунок.',
  );
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Замовлення №${number}`);

  // A note for colleagues: written, marked in the list, deleted again (#705).
  const notes = page.getByRole('region', { name: 'Нотатки працівників' });
  await notes.getByText('Додати нотатку').click();
  await notes.getByLabel('Нотатка для колег').fill('Телефонували, не відповідає.');
  await checkAccessibility(page, testInfo, 'an order with the note form open');
  await notes.getByRole('button', { name: 'Зберегти нотатку' }).click();
  await expect(notes.getByRole('listitem')).toContainText('Телефонували, не відповідає.');
  await expect(notes.getByLabel('Нотатка для колег')).toBeHidden();

  // A note half typed stays when the connection drops, and when a colleague adds one meanwhile.
  const draft = notes.getByLabel('Нотатка для колег');
  await notes.getByText('Додати нотатку').click();
  await draft.fill('Просили подзвонити ввечері.');
  await page.route('**/orders/**', (route) => route.abort());
  await notes.getByRole('button', { name: 'Зберегти нотатку' }).click();
  await expect(notes.getByText(/не відповів/)).toBeVisible();
  await expect(draft).toHaveValue('Просили подзвонити ввечері.');
  await page.unroute('**/orders/**');
  await draft.fill('Просили подзвонити о 19:00.');
  const colleague = await office.newPage();
  await colleague.goto(page.url());
  const theirs = colleague.getByRole('region', { name: 'Нотатки працівників' });
  await hydrated(theirs.getByRole('button', { name: 'Зберегти нотатку', includeHidden: true }));
  await theirs.getByText('Додати нотатку').click();
  await theirs.getByLabel('Нотатка для колег').fill('Зайва нотатка.');
  await theirs.getByRole('button', { name: 'Зберегти нотатку' }).click();
  await expect(theirs.getByText('Зайва нотатка.')).toBeVisible();
  await colleague.close();
  await notes.getByText('Видалити', { exact: true }).click();
  await notes.getByRole('button', { name: 'Так, видалити' }).click();
  await expect(notes.getByText('Зайва нотатка.')).toBeVisible();
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue('Просили подзвонити о 19:00.');
  await page.goto('/orders');
  await expect(row.getByText('Є нотатка працівника')).toBeVisible();
  await page.getByRole('link', { name: `№${number}` }).click();
  await notes.getByText('Видалити', { exact: true }).click();
  await notes.getByRole('button', { name: 'Так, видалити' }).click();
  await expect(notes.getByText('Нотатку видалено', { exact: true })).toHaveCount(2);
  await expect(notes.getByText('Зайва нотатка.')).toHaveCount(0);
  await shop.reload();
  await expect(shop.getByText(/нотатк/i)).toHaveCount(0);

  await expect(page.getByText('Прийнято', { exact: true }).first()).toBeVisible();

  const pack = page.getByRole('button', { name: 'Почати збирання' });
  await hydrated(pack);
  await pack.click();
  await expect(page.getByText('Замовлення передано на збирання.')).toBeVisible();

  await page.getByText('Створити накладну', { exact: true }).click();
  await page.getByLabel('Вага, кг').fill('0,8');
  await page.getByLabel('Довжина, см').fill('30');
  await page.getByLabel('Ширина, см').fill('20');
  await page.getByLabel('Висота, см').fill('10');
  await page.getByRole('button', { name: 'Створити накладну в Новій пошті' }).click();
  await expect(page.getByText('Накладну створено.')).toBeVisible();
  const parcel = await page
    .getByText(/^\d{14} ·/)
    .first()
    .textContent();
  const waybill = parcel?.match(/\d{14}/)?.[0] ?? 'missing';

  // The label opens in a tab of its own; what is on it is Nova Poshta's (here: the fake's) business.
  const printed = async (button: string | RegExp) => {
    const file = office.waitForEvent('response', (one) => one.url().includes('/api/waybills/'));
    await page.getByRole('button', { name: button }).click();
    expect((await file).headers()['content-type']).toBe('application/pdf');
  };
  await printed('Надрукувати');
  await page.goto('/waybills?view=ready');
  const others = page.getByRole('checkbox', { name: 'Вибрати всі на цій сторінці' });
  await hydrated(others);
  await others.uncheck();
  await expect(page.getByRole('button', { name: 'Надрукувати: 0' })).toBeDisabled();
  await page.getByRole('checkbox', { name: `Друкувати для замовлення №${number}` }).check();
  await printed('Надрукувати: 1');
  await page.getByRole('link', { name: `№${number}` }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Замовлення №${number}`);

  // The post office takes the parcel; the worker asks Nova Poshta where it is.
  const handedOver = await fetch(`${FAKE_NOVA_POSHTA}/move`, {
    method: 'POST',
    body: new URLSearchParams({ number: waybill, to: 'in_transit' }),
  });
  expect(handedOver.ok).toBe(true);
  await expect(async () => {
    await page.reload();
    await expect(page.getByText('Відправлено', { exact: true }).first()).toBeVisible({
      timeout: 1000,
    });
  }).toPass({ timeout: 30_000 });

  await shop.reload();
  await expect(shop.getByText('Відправлено').first()).toBeVisible();
  await customer.close();
  await office.close();
});
