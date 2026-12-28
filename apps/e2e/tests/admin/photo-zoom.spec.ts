import { randomBytes } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import { API, STOREFRONT } from '../../stack/stack-config.js';
import { asStaff, checkAccessibility, expect, hydrated } from '../shop.js';
import { test } from './admin.js';

/** The large view of a product's photos (#715): here, because only this stack has storage. */

/** A fabric with two tall photos of 2600 × 3900, on sale. */
async function fabricWithPhotos(page: Page): Promise<string> {
  const code = randomBytes(3).toString('hex');
  const { items } = (await (await fetch(`${API}/store/products?limit=1`)).json()) as {
    items: { slug: string }[];
  };
  const example = (await (await fetch(`${API}/store/products/${items[0]?.slug ?? ''}`)).json()) as {
    category: { id: string };
  };
  const product = await asStaff<{ id: string; slug: string }>('POST', '/admin/products', {
    categoryId: example.category.id,
    name: { uk: `Тканина ${code}` },
    status: 'active',
    variants: [{ sku: `E2E-ZOOM-${code}`, price: { amount: 10_000, currency: 'UAH' } }],
  });
  for (const alt of ['Перше', 'Друге']) {
    const path = `/admin/products/${product.id}/images`;
    const upload = await asStaff<{ key: string; url: string; fields: Record<string, string> }>(
      'POST',
      `${path}/uploads`,
      { contentType: 'image/jpeg' },
    );
    const form = new FormData();
    for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
    form.append('file', new Blob([Uint8Array.from(await stripes(page))]));
    expect((await fetch(upload.url, { method: 'POST', body: form })).ok).toBe(true);
    await asStaff('POST', path, { key: upload.key, alt: { uk: alt } });
  }
  return product.slug;
}

async function stripes(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 2600, height: 3900 });
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('No canvas');
    context.fillStyle = '#a33';
    for (let y = 0; y < 3900; y += 40) context.fillRect(0, y, 2600, 20);
    return canvas.toDataURL('image/jpeg');
  });
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

async function boxOf(photo: Locator) {
  const box = await photo.boundingBox();
  if (box === null) throw new Error('The photo is not drawn');
  return box;
}

/** Which spot of the photo is at this point of the screen, 0 to 1 across and down. */
async function spotAt(photo: Locator, x: number, y: number): Promise<[number, number]> {
  const box = await boxOf(photo);
  return [(x - box.x) / box.width, (y - box.y) / box.height];
}

async function open(page: Page, slug: string) {
  await page.goto(`${STOREFRONT}/product/${slug}`);
  const button = page.getByRole('button', { name: /Збільшити фото/ });
  await hydrated(button);
  await button.click();
  const view = page.getByRole('dialog');
  const photo = view.getByRole('img', { name: 'Перше' });
  await expect.poll(async () => (await boxOf(photo)).width).toBeGreaterThan(100);
  await expect.poll(async () => (await boxOf(photo)).height).toBeGreaterThan(300);
  return { button, view, photo };
}

test('a photo opens whole, sharp, and is looked at closely by mouse and keyboard', async ({
  page,
}, testInfo) => {
  // The worker looks for photos without copies once a minute.
  test.setTimeout(150_000);
  const slug = await fabricWithPhotos(page);
  const large = async () => {
    const { images } = (await (await fetch(`${API}/store/products/${slug}`)).json()) as {
      images: { large: { url: string } | null }[];
    };
    return images.map((image) => image.large?.url ?? '');
  };
  await expect
    .poll(large, { timeout: 90_000, intervals: [2000] })
    .toEqual([expect.stringContaining('-2400.webp'), expect.stringContaining('-2400.webp')]);

  const loaded: string[] = [];
  page.on('request', (request) => loaded.push(request.url()));
  await page.goto(`${STOREFRONT}/product/${slug}`, { waitUntil: 'networkidle' });
  expect(loaded.filter((url) => url.endsWith('-2400.webp'))).toEqual([]);

  const { button, view, photo } = await open(page, slug);
  await expect.poll(() => loaded.filter((url) => url.endsWith('-2400.webp')).length).toBe(1);
  const area = view.getByRole('group', { name: /^Фото/ });
  const [whole, room] = [await boxOf(photo), await boxOf(area)];
  expect(whole.width / whole.height).toBeCloseTo(2 / 3, 1);
  expect(whole.height).toBeLessThanOrEqual(room.height + 1);
  await checkAccessibility(page, testInfo, 'the large view of a photo');

  // A click zooms in on that spot, another back out.
  const [x, y] = [whole.x + whole.width * 0.7, whole.y + whole.height * 0.4];
  await page.mouse.click(x, y);
  await expect.poll(async () => (await boxOf(photo)).width).toBeCloseTo(whole.width * 2, -1);
  const [, down] = await spotAt(photo, x, y);
  expect(down).toBeCloseTo(0.4, 1);
  await page.mouse.click(x, y);
  await expect.poll(async () => (await boxOf(photo)).width).toBeCloseTo(whole.width, -1);

  // By keyboard: zoom in twice, move the photo, and it does not turn to the next one.
  const closer = view.getByRole('button', { name: 'Наблизити' });
  await closer.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(closer).toHaveAttribute('aria-disabled', 'true');
  await area.focus();
  const before = await boxOf(photo);
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await boxOf(photo)).y).toBeLessThan(before.y);

  // The next photo starts whole, and the page shows it too after closing.
  await view.getByRole('button', { name: 'Наступне фото' }).click();
  await expect(view.getByText('2 з 2')).toBeVisible();
  await expect
    .poll(async () => (await boxOf(view.getByRole('img', { name: 'Друге' }))).width)
    .toBeCloseTo(whole.width, -1);
  await page.keyboard.press('Escape');
  await expect(view).toBeHidden();
  await expect(button).toBeFocused();
  await expect(button.getByRole('img', { name: 'Друге' })).toBeVisible();
});

test('two fingers zoom a photo on a phone, and one moves it @phone', async ({ page }) => {
  const slug = await fabricWithPhotos(page);
  const { view, photo } = await open(page, slug);
  const whole = await boxOf(photo);
  const [x, y] = [whole.x + whole.width / 2, whole.y + whole.height / 2];
  const browser = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
    browser.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(([px, py], id) => ({ x: px, y: py, id })),
    });

  await touch('touchStart', [
    [x - 40, y],
    [x + 40, y],
  ]);
  for (const apart of [60, 80, 100, 120])
    await touch('touchMove', [
      [x - apart, y],
      [x + apart, y],
    ]);
  await touch('touchEnd', []);
  await expect.poll(async () => (await boxOf(photo)).width / whole.width).toBeCloseTo(3, 0);
  // The photo grew, not the page with its buttons.
  expect(await page.evaluate(() => visualViewport?.scale)).toBe(1);
  expect((await spotAt(photo, x, y))[1]).toBeCloseTo(0.5, 1);

  const before = await boxOf(photo);
  await touch('touchStart', [[x, y]]);
  for (const up of [20, 60, 100, 140]) await touch('touchMove', [[x, y - up]]);
  await touch('touchEnd', []);
  await expect.poll(async () => (await boxOf(photo)).y).toBeLessThan(before.y - 50);
  // The photo glides on after the finger. Chrome takes a tap meanwhile, anywhere on the page, for
  // "stop", and not for a click: so wait until it is still.
  await expect
    .poll(async () => {
      const { y: earlier } = await boxOf(photo);
      await page.waitForTimeout(200);
      return (await boxOf(photo)).y - earlier;
    })
    .toBe(0);

  await view.getByRole('button', { name: 'Закрити фото' }).tap();
  await expect(view).toBeHidden();
});
