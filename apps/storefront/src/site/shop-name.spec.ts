import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

vi.mock('next-intl/server', () => ({
  getTranslations: ({ locale, namespace }: { locale: 'uk' | 'en'; namespace: 'Shop' | 'Home' }) =>
    Promise.resolve(
      (key: string) =>
        ({ uk, en })[locale][namespace][key as keyof (typeof uk)['Shop' | 'Home']] as string,
    ),
}));

/** The settings are read once per process, so every case starts a new one. */
async function namesWith(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const { shopName, shopDescription } = await import('./shop-name');
  return {
    names: [await shopName('uk'), await shopName('en')],
    descriptions: [await shopDescription('uk'), await shopDescription('en')],
  };
}

describe('the shop’s name and description (#666)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('API_URL', 'http://127.0.0.1:3000');
    vi.stubEnv('ASSETS_BASE_URL', 'http://127.0.0.1:8333/shop-media');
    vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('are neutral when unset', async () => {
    expect(await namesWith({})).toEqual({
      names: ['Магазин', 'Shop'],
      descriptions: [uk.Home.description, en.Home.description],
    });
  });

  it('use the Ukrainian name in English too, but never the Ukrainian description', async () => {
    expect(
      await namesWith({ SHOP_NAME_UK: 'Льон', SHOP_DESCRIPTION_UK: 'Льон на метри.' }),
    ).toEqual({ names: ['Льон', 'Льон'], descriptions: ['Льон на метри.', en.Home.description] });
  });

  it('are each language’s own when both are set', async () => {
    const { names, descriptions } = await namesWith({
      SHOP_NAME_UK: 'Льон',
      SHOP_NAME_EN: 'Linen',
      SHOP_DESCRIPTION_EN: 'Linen by the metre.',
    });
    expect(names).toEqual(['Льон', 'Linen']);
    expect(descriptions).toEqual([uk.Home.description, 'Linen by the metre.']);
  });
});
