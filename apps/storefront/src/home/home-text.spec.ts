import { LOCALES, saveHomePageRequestSchema } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { describe, expect, it, vi } from 'vitest';

import { homePage, startHomeText } from './home-text';

let answer: { data?: unknown; error?: unknown; response: Response };

vi.mock('../kept-api-client', () => ({
  getKeptApiClient: () => ({ GET: () => Promise.resolve(answer) }),
}));
vi.mock('../site/shop-name', () => ({ shopDescription: () => Promise.resolve('Опис') }));

describe('the front page’s texts (#734)', () => {
  it('starts with texts the admin can save, in every language', async () => {
    const texts = Object.fromEntries(
      await Promise.all(LOCALES.map(async (locale) => [locale, await startHomeText(locale)])),
    ) as Record<Locale, unknown>;
    const request = { version: 1, texts, printing: true };
    expect(saveHomePageRequestSchema.safeParse(request).error).toBeUndefined();
  });

  it('shows what was saved, and the first texts while nothing was or the API is down', async () => {
    const start = { text: await startHomeText('uk'), printing: true };
    answer = { data: { page: null }, response: new Response(null, { status: 200 }) };
    expect(await homePage('uk')).toEqual(start);
    answer = { error: {}, response: new Response(null, { status: 503 }) };
    expect(await homePage('uk')).toEqual(start);
    const page = {
      language: 'uk',
      languages: ['uk'],
      text: { ...start.text, title: 'Льон' },
      printing: false,
    };
    answer = { data: { page }, response: new Response(null, { status: 200 }) };
    expect(await homePage('uk')).toEqual(page);
  });
});
