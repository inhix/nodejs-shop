import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { emailFrameSchema } from '@shop/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: ({ locale }: { locale: string }) =>
    Promise.resolve(() => (locale === 'en' ? 'Shop' : 'Магазин')),
}));

const PICTURES = join(import.meta.dirname, '../../../e2e/shop-files');
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'email-frame-'));
  vi.resetModules();
  vi.stubEnv('API_URL', 'http://127.0.0.1:3000');
  vi.stubEnv('ASSETS_BASE_URL', 'http://127.0.0.1:8333/shop-media');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  vi.stubEnv('SHOP_FILES_DIR', folder);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

async function frame() {
  const { GET } = await import('../app/api/email-frame/route');
  // Strict about what the worker will read.
  return emailFrameSchema.parse(await (await GET()).json());
}

it('tells the worker the logo for emails, the names and the contacts (ADR 0062)', async () => {
  copyFileSync(join(PICTURES, 'email-logo.png'), join(folder, 'email-logo.png'));
  vi.stubEnv('SHOP_NAME_UK', 'Тканини');
  vi.stubEnv('SHOP_NAME_EN', 'Fabrics');
  vi.stubEnv('SELLER_PHONE', '+380 44 123 45 67');
  const { logo, names, contactDetails } = await frame();
  expect(logo).toMatchObject({ width: 480, height: 96 });
  expect(names).toEqual({ uk: 'Тканини', en: 'Fabrics', ru: 'Тканини' });
  expect(contactDetails).toEqual({ phone: '+380 44 123 45 67', email: '', hours: { uk: '' } });

  const { GET } = await import('../app/shop-files/[file]/route');
  const picture = await GET(new Request(`https://shop.example.com${logo?.path ?? ''}`), {
    params: Promise.resolve({ file: 'email-logo.png' }),
  });
  expect(picture.headers.get('content-type')).toBe('image/png');
});

it('has the neutral name and no logo without the shop’s own', async () => {
  expect(await frame()).toMatchObject({
    logo: null,
    names: { uk: 'Магазин', en: 'Shop', ru: 'Магазин' },
  });
});

it('refuses an SVG, which Gmail and Outlook do not show', async () => {
  writeFileSync(join(folder, 'email-logo.svg'), '<svg viewBox="0 0 1 1"/>');
  await expect(frame()).rejects.toThrow('email-logo.svg: expected');
});
