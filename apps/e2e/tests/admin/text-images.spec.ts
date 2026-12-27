import { randomBytes } from 'node:crypto';

import { STOREFRONT } from '../../stack/stack-config.js';
import { asStaff, create, expect, hydrated, removeAsStaff, test } from '../shop.js';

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
