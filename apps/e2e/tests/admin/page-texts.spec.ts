import { STOREFRONT } from '../../stack/stack-config.js';
import { asStaff, expect } from '../shop.js';
import { test } from './admin.js';

interface Edited<Text> {
  readonly version: number;
  readonly savedAt: string | null;
  readonly outdated: readonly string[];
  readonly texts: { readonly uk: Text };
}

const PAGE = '/admin/pages/delivery-payment';

/** Opens the address until it shows this: the worker tells the shop about a change. */
async function soon(check: () => Promise<void>): Promise<void> {
  await expect(check).toPass({ timeout: 15_000, intervals: [500] });
}

test('the shop shows an edited page at once, and its first text again when that is restored (#734)', async ({
  page,
}) => {
  const heading = page.getByRole('heading', { level: 1 });
  const before = await asStaff<Edited<{ title: string }>>('GET', PAGE);
  expect(before.savedAt).toBeNull();
  // From the shop's own files, not this repository's.
  expect(before.texts.uk.title).toBe('Доставка прикладу');

  const saved = await asStaff<Edited<{ title: string }>>('PUT', PAGE, {
    version: before.version,
    texts: {
      uk: { title: 'Доставка по-новому', text: '## Строки\n\nПродає **{{sellerName}}**.' },
      en: { title: 'New delivery', text: 'Sold by {{sellerName}}.' },
    },
  });
  try {
    await soon(async () => {
      await page.goto(`${STOREFRONT}/delivery-payment`);
      await expect(heading).toHaveText('Доставка по-новому', { timeout: 500 });
    });
    await expect(page.getByRole('heading', { level: 2, name: 'Строки' })).toBeVisible();
    await expect(page.getByRole('main').locator('strong')).toHaveText('ФОП Приклад & Ко');
    await expect(page).toHaveTitle(/Доставка по-новому/);

    // The shop keeps each language on its own, so each may be behind for a moment.
    await soon(async () => {
      await page.goto(`${STOREFRONT}/en/delivery-payment`);
      await expect(heading).toHaveText('New delivery', { timeout: 500 });
    });
    await expect(page.getByText('The Ukrainian version of this page')).toBeVisible();
    // Without a Russian text: the Ukrainian one, which search engines are not offered twice.
    await soon(async () => {
      await page.goto(`${STOREFRONT}/ru/delivery-payment`);
      await expect(heading).toHaveText('Доставка по-новому', { timeout: 500 });
    });
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  } finally {
    await asStaff('POST', '/admin/page-versions/delivery-payment/restore', {
      version: saved.version,
      restore: before.version,
    });
  }
  await soon(async () => {
    await page.goto(`${STOREFRONT}/delivery-payment`);
    await expect(heading).toHaveText('Доставка прикладу', { timeout: 500 });
  });
});

test('the shop shows an edited front page, without the part about printing (#734)', async ({
  page,
}) => {
  const heading = page.getByRole('heading', { level: 1 });
  const { version, texts, printing } = await asStaff<Edited<object> & { printing: boolean }>(
    'GET',
    '/admin/home-page',
  );
  const saved = await asStaff<Edited<object> & { printing: boolean }>('PUT', '/admin/home-page', {
    version,
    texts: { ...texts, uk: { ...texts.uk, title: 'Льон і бавовна' } },
    printing: false,
  });
  expect(saved.outdated).toEqual(['en', 'ru']);
  try {
    await soon(async () => {
      await page.goto(`${STOREFRONT}/`);
      await expect(heading).toHaveText('Льон і бавовна', { timeout: 500 });
    });
    await expect(page.locator('#print, a[href="#print"]')).toHaveCount(0);
  } finally {
    await asStaff('PUT', '/admin/home-page', { version: saved.version, texts, printing });
  }
});
