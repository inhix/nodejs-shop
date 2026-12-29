import {
  checkAccessibility,
  emailText,
  expect,
  hydrated,
  stack,
  test,
  uniqueEmail,
  uniquePhone,
} from './shop.js';

/** Letters Ukrainian has and Russian does not. */
const UKRAINIAN = /[іїєґ]/i;

test('a customer finds a product and orders it in Russian (#729) @phone', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  const switcher = page.getByRole('contentinfo').getByRole('link', { name: 'Русский' });
  await expect(switcher).toHaveAttribute('href', '/ru');
  await switcher.click();
  await expect(page).toHaveURL(/\/ru$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');

  // Found by a word only its Russian name has.
  await page.goto('/ru/catalog?q=зимняя');
  await page.getByRole('main').getByRole('link', { name: 'Шапка зимняя' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/ru/product/${stack().products.hat}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Шапка зимняя');
  const add = page.getByRole('button', { name: 'Добавить в корзину' });
  await hydrated(add);
  await add.click();
  await expect(page.getByText('Добавлено в корзину')).toBeVisible();

  await page.goto('/ru/cart');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Корзина');
  await expect(page.getByRole('main')).toContainText('Шапка зимняя');
  await page.goto('/ru/checkout');
  const city = page.getByRole('combobox', { name: 'Город' });
  await hydrated(city);
  const email = uniqueEmail();
  await page.getByLabel('Фамилия').fill('Коваль');
  await page.getByLabel('Имя', { exact: true }).fill('Олена');
  await page.getByLabel('Электронная почта').fill(email);
  await page.getByLabel('Телефон').fill(uniquePhone());
  await city.fill('Тест');
  // Nova Poshta's cities stay as it calls them.
  await page.getByRole('option', { name: /Тестоград/ }).click();
  await page.getByRole('radio', { name: /Отделение №1/ }).check();
  await page.getByRole('radio', { name: /Оплата при получении/ }).check();
  await checkAccessibility(page, testInfo, '/ru/checkout');
  await page.getByRole('button', { name: 'Подтвердить заказ' }).click();

  await expect(page).toHaveURL(/\/ru\/orders\/[0-9a-f-]{36}$/);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(/Заказ №\d+/);
  await expect(page.getByText('Принят, оплата при получении').first()).toBeVisible();
  const number = (await heading.textContent())?.match(/№(\d+)/)?.[1] ?? 'missing';
  const text = await emailText(email, `Заказ №${number}`);
  expect(text).toContain('Шапка зимняя');
  expect(text).toMatch(/\/ru\/orders\//);
});

test('a product without a Russian name is shown in Ukrainian, and not offered to Google', async ({
  page,
}) => {
  const { hat, sneakers } = stack().products;
  const robots = page.locator('meta[name="robots"]');
  const russian = page.locator('link[hreflang="ru"]');

  await page.goto(`/ru/product/${sneakers}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Кеди');
  await expect(page.getByRole('button', { name: 'Добавить в корзину' })).toBeVisible();
  await expect(robots.last()).toHaveAttribute('content', /noindex/);
  await expect(russian).toHaveCount(0);
  await expect(page.locator('link[hreflang="en"]')).toHaveCount(1);

  await page.goto(`/ru/product/${hat}`);
  await expect(russian).toHaveAttribute('href', new RegExp(`/ru/product/${hat}$`));
});

test('lists mark the names that have no Russian translation as Ukrainian (#773)', async ({
  page,
}) => {
  const { fabric } = stack().products;
  const main = page.getByRole('main');
  // Soft, so that one place without it does not hide the others.
  const marked = expect.configure({ soft: true });

  await page.goto('/ru/catalog?q=кеди');
  await marked(main.getByRole('heading', { name: 'Кеди', exact: true })).toHaveAttribute(
    'lang',
    'uk',
  );
  await page.goto('/ru/catalog?q=зимняя');
  const translated = main.getByRole('heading', { name: 'Шапка зимняя' });
  await expect(translated).toBeVisible();
  await expect(translated).not.toHaveAttribute('lang');
  await page.goto('/en/catalog?q=hat');
  const english = main.getByRole('heading', { name: 'Hat', exact: true });
  await expect(english).toBeVisible();
  await expect(english).not.toHaveAttribute('lang');

  await page.goto(`/ru/product/${fabric}`);
  const similar = page.getByRole('region', { name: 'Похожие ткани' });
  await marked(similar.getByRole('heading', { level: 3 }).first()).toHaveAttribute('lang', 'uk');

  await page.goto('/ru');
  const newest = page
    .getByRole('region', { name: 'Новинки' })
    .getByRole('link', { name: /від|от/ });
  await marked(newest.getByText(/^(Тканина|Батист|Сатин) \d+$/).first()).toHaveAttribute(
    'lang',
    'uk',
  );

  const search = page.getByRole('combobox', { name: 'Поиск товаров' });
  await hydrated(search);
  const option = (name: string) => page.getByRole('option').getByText(name, { exact: true });
  await search.fill('кед');
  await marked(option('Кеди')).toHaveAttribute('lang', 'uk');
  await search.fill('зимняя');
  await expect(option('Шапка зимняя')).toBeVisible();
  await expect(option('Шапка зимняя')).not.toHaveAttribute('lang');
  await expect(page.getByRole('option').locator('[lang]')).toHaveCount(0);
});

test('the Russian pages have no Ukrainian of their own, and the legal ones say which text binds', async ({
  page,
}) => {
  for (const path of ['/ru/login', '/ru/register', '/ru/cart', '/ru/offer', '/ru/returns']) {
    await page.goto(path);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await main.innerText(), path).not.toMatch(UKRAINIAN);
  }
  await expect(page.getByRole('main')).toContainText('украинск');
});
