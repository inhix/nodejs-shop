import { randomBytes } from 'node:crypto';

import type { Page } from '@playwright/test';

import { STOREFRONT } from '../../stack/stack-config.js';
import { asStaff, checkAccessibility, create, expect, hydrated, removeAsStaff } from '../shop.js';
import { test } from './admin.js';

test('an image in a category text shows whole on any screen (#636) @phone', async ({ page }) => {
  const upload = await asStaff<{ key: string; url: string; fields: Record<string, string> }>(
    'POST',
    '/admin/text-images/uploads',
    { contentType: 'image/png' },
  );
  // A real image of a known size: a picture of the empty page.
  await page.setViewportSize({ width: 1200, height: 800 });
  const form = new FormData();
  for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
  form.append('file', new Blob([Uint8Array.from(await page.screenshot({ scale: 'css' }))]));
  expect((await fetch(upload.url, { method: 'POST', body: form })).ok).toBe(true);
  const { key } = await asStaff<{ key: string }>('POST', '/admin/text-images', {
    key: upload.key,
    width: 1200,
    height: 800,
  });
  const slug = `ilustrovana-${randomBytes(4).toString('hex')}`;
  const category = await create('/admin/categories', {
    name: { uk: 'Ілюстрована', en: 'Illustrated' },
    slug,
    parentId: null,
    description: { uk: `Перед фото.\n\n![Рулони льону](${key})\n\nПісля фото.` },
  });
  try {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${STOREFRONT}/catalog/${slug}`);
      const more = page.getByRole('button', { name: 'Читати повністю' });
      await hydrated(more);
      await more.click();
      const image = page.getByRole('img', { name: 'Рулони льону' });
      await image.scrollIntoViewIfNeeded();
      await expect
        .poll(() => image.evaluate((shown: HTMLImageElement) => shown.naturalWidth))
        .toBe(1200);
      const box = await image.boundingBox();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
      expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(1.5, 1);
    }
  } finally {
    await removeAsStaff(`/admin/categories/${category.id}`, 1);
  }
});

/** Files as staff have them, drawn by the browser. */
async function drawn(page: Page, kind: 'photo' | 'logo'): Promise<Buffer> {
  const bytes = await page.evaluate(async (what) => {
    const canvas = document.createElement('canvas');
    const [width, height] = what === 'photo' ? [4000, 3000] : [600, 300];
    Object.assign(canvas, { width, height });
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('No canvas');
    if (what === 'photo') {
      // Fine grain makes the file as large as a real one.
      const image = context.createImageData(width, height);
      for (let at = 0; at < image.data.length; at += 1) {
        image.data[at] = at % 4 === 3 ? 255 : 100 + Math.random() * 80;
      }
      context.putImageData(image, 0, 0);
      // Red at the left of the file, which is the top once it is turned.
      context.fillStyle = '#f00';
      context.fillRect(0, 0, 1000, height);
    } else {
      context.fillStyle = '#00f';
      context.fillRect(0, 0, 300, 300);
    }
    const blob = await new Promise<Blob | null>((done) => {
      canvas.toBlob(done, what === 'photo' ? 'image/jpeg' : 'image/png', 0.92);
    });
    return [...new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0))];
  }, kind);
  return Buffer.from(bytes);
}

/** As a phone held upright saves it: lying on its side, with a note to turn it and a place. */
function sideways(jpeg: Buffer): Buffer {
  const tiff = Buffer.from('4d4d002a00000008000101120003000000010006000000000000', 'hex');
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(exif.length + 2);
  const comment = Buffer.from('\xff\xfe\x00\x0bgps-place', 'latin1');
  return Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from([0xff, 0xe1]),
    length,
    exif,
    comment,
    jpeg.subarray(2),
  ]);
}

/** The stored file's size, and its colour at a point given in shares of its sides. */
async function look(page: Page, file: Buffer, [x, y]: readonly [number, number]) {
  return page.evaluate(
    async ({ bytes, at }) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context?.drawImage(image, 0, 0);
      const pixel = context?.getImageData(image.width * at.x, image.height * at.y, 1, 1).data;
      return { width: image.width, height: image.height, pixel: [...(pixel ?? [])] };
    },
    { bytes: [...file], at: { x, y } },
  );
}

test('staff add photos to a text, describe them, and the shop shows them (#636)', async ({
  browser,
  staff,
}, testInfo) => {
  const slug = `foto-${randomBytes(4).toString('hex')}`;
  const category = await create('/admin/categories', {
    name: { uk: 'З фото' },
    slug,
    parentId: null,
    description: { uk: 'Перший абзац.\n\nДругий абзац.' },
  });
  const context = await browser.newContext({ storageState: staff });
  const page = await context.newPage();
  await page.goto(`/categories/${category.id}`);
  const save = page.getByRole('button', { name: 'Зберегти', exact: true }).first();
  await hydrated(save);
  const text = page.getByRole('textbox', { name: 'Текст про категорію українською' });
  const tool = page
    .getByRole('toolbar', { name: 'Оформлення: Текст про категорію українською' })
    .getByRole('button', { name: 'Фото', exact: true });
  const choose = page.getByLabel('Файл');
  const describe = page.getByLabel('Що на фото');
  const add = page.getByRole('button', { name: 'Додати фото' });

  await text.getByText('Перший абзац.').click();
  await tool.click();
  await expect(choose).toBeFocused();
  await add.click();
  await expect(page.getByText('Виберіть фото.')).toBeVisible();
  await expect(page.getByText('Опишіть фото кількома словами.')).toBeVisible();
  await checkAccessibility(page, testInfo, 'the photo box of a text');
  await describe.fill('Не фото');
  await choose.setInputFiles({
    name: 'x.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('not a photo'),
  });
  await add.click();
  await expect(page.getByText('Файл пошкоджений або це не фото. Виберіть інший.')).toBeVisible();

  const photo = sideways(await drawn(page, 'photo'));
  expect(photo.length).toBeGreaterThan(3 * 1024 * 1024);
  await choose.setInputFiles({ name: 'IMG_1.jpg', mimeType: 'image/jpeg', buffer: photo });
  await describe.fill('Льон [сувій]');
  // Enter adds the photo; in another field it would save the form.
  await page.keyboard.press('Enter');
  const linen = text.getByRole('img', { name: 'Льон [сувій]' });
  await expect(linen).toBeVisible();
  await expect(describe).toHaveCount(0);
  // The cursor is after the photo.
  await page.keyboard.type('Далі: ');
  await expect(text.getByText('Далі: Другий абзац.')).toBeVisible();

  await tool.click();
  await choose.setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: await drawn(page, 'logo'),
  });
  await describe.fill('Знак');
  await add.click();
  const logo = text.getByRole('img', { name: 'Знак' });
  await expect(logo).toBeVisible();

  // What is stored: turned the right way up, small, and without the hidden notes.
  const stored = async (image: typeof linen) => {
    const answer = await page.request.get((await image.getAttribute('src')) ?? '');
    return { type: answer.headers()['content-type'], file: await answer.body() };
  };
  const big = await stored(linen);
  expect(big.file.length).toBeLessThanOrEqual(1024 * 1024);
  expect(big.file.includes('gps-place')).toBe(false);
  const top = await look(page, big.file, [0.5, 0.1]);
  expect([top.width, top.height]).toEqual([1200, 1600]);
  expect(top.pixel[0]).toBeGreaterThan(220);
  expect(top.pixel[1]).toBeLessThan(40);
  const small = await stored(logo);
  const empty = await look(page, small.file, [0.75, 0.5]);
  expect([empty.width, empty.height, empty.pixel[3]]).toEqual([600, 300, 0]);

  // A photo can be cut and put elsewhere, and described anew.
  await logo.click();
  await page.keyboard.press('ControlOrMeta+x');
  await expect(logo).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(logo).toBeVisible();
  await logo.click();
  await tool.click();
  await expect(describe).toHaveValue('Знак');
  await describe.fill('Знак магазину');
  await page.getByRole('button', { name: 'Зберегти опис' }).click();
  await expect(text.getByRole('img', { name: 'Знак магазину' })).toBeVisible();

  await save.click();
  await expect(page.getByText('Збережено.')).toBeVisible();
  await page.reload();
  await expect(text.getByRole('img')).toHaveCount(2);

  // The same photo in English: no second upload, only its own description.
  const uploads: string[] = [];
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && !sent.url().includes(`/categories/${category.id}`)) {
      uploads.push(sent.url());
    }
  });
  await hydrated(save);
  const english = page.getByRole('textbox', { name: 'Текст про категорію англійською' });
  const englishTool = page
    .getByRole('toolbar', { name: 'Оформлення: Текст про категорію англійською' })
    .getByRole('button', { name: 'Фото', exact: true });
  const source = await text.getByRole('img', { name: 'Знак магазину' }).getAttribute('src');
  expect(source).not.toBeNull();
  const showEnglish = page.getByRole('button', { name: /^Англійська/ });
  await showEnglish.click();
  await english.fill('Linen.');
  await englishTool.click();
  const nearby = page.getByRole('group', { name: 'Фото з тексту іншою мовою' });
  await expect(nearby.getByRole('button')).toHaveCount(2);
  await nearby.getByRole('button', { name: 'Знак магазину' }).click();
  await expect(page.getByText('В іншому тексті: «Знак магазину».')).toBeVisible();
  await checkAccessibility(page, testInfo, 'the photo box with photos of the other language');
  await describe.fill('The shop’s sign');
  await page.keyboard.press('Enter');
  const sign = english.getByRole('img', { name: 'The shop’s sign' });
  await expect(sign).toBeVisible();
  await expect(sign).toHaveAttribute('src', source ?? '');
  await englishTool.click();
  // Open again without that one: the text has it now.
  await expect(describe).toHaveValue('');
  await expect(nearby.getByRole('button')).toHaveCount(1);
  await page.keyboard.press('Escape');
  expect(uploads).toEqual([]);
  await save.click();
  await expect(page.getByText('Збережено.')).toBeVisible();
  // Opened again, so that the next «Збережено.» is the next save's.
  await page.reload();
  await hydrated(showEnglish);
  await showEnglish.click();
  await expect(english.getByRole('img')).toHaveCount(1);

  const shop = await browser.newPage();
  await shop.goto(`${STOREFRONT}/en/catalog/${slug}`);
  await expect(shop.getByRole('main').getByRole('img', { name: 'The shop’s sign' })).toBeAttached();
  const main = shop.getByRole('main');
  await shop.goto(`${STOREFRONT}/catalog/${slug}`);
  const more = shop.getByRole('button', { name: 'Читати повністю' });
  await hydrated(more);
  await more.click();
  for (const name of ['Льон [сувій]', 'Знак магазину']) {
    const image = main.getByRole('img', { name });
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() => image.evaluate((shown: HTMLImageElement) => shown.naturalWidth))
      .toBeGreaterThan(0);
  }

  await hydrated(save);
  await page.getByRole('button', { name: /^Українська/ }).click();
  await text.getByRole('img', { name: 'Льон [сувій]' }).click();
  await tool.click();
  await page.getByRole('button', { name: 'Прибрати фото' }).click();
  await save.click();
  await expect(page.getByText('Збережено.')).toBeVisible();
  await shop.reload();
  await expect(main.getByRole('img', { name: 'Знак магазину' })).toBeAttached();
  await expect(main.getByRole('img', { name: 'Льон [сувій]' })).toHaveCount(0);
  await shop.close();
  await context.close();
  await removeAsStaff(`/admin/categories/${category.id}`, 4);
});
