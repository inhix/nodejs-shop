import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { countCatalogChange } from '../catalog-changes';
import type { languageOffPath as LanguageOffPath } from './language-gate';

/** The languages the API answers with, or no answer. */
let api: readonly string[] | 'down';
let asked: number;
let languageOffPath: typeof LanguageOffPath;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
  vi.stubGlobal('fetch', () => {
    asked += 1;
    if (api === 'down') return Promise.reject(new TypeError('fetch failed'));
    return Promise.resolve(Response.json({ languages: api }));
  });
  api = ['uk'];
  asked = 0;
  // The last answer lives in the module.
  vi.resetModules();
  ({ languageOffPath } = await import('./language-gate'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

describe('languageOffPath (#729)', () => {
  it('leads from a page in a language that is off to the Ukrainian one', async () => {
    for (const [from, to] of [
      ['/en', '/'],
      ['/en/', '/'],
      ['/en/catalog/lon', '/catalog/lon'],
      ['/%65n/catalog', '/catalog'],
      // Not another site's address.
      ['/en//evil.example', '/evil.example'],
    ] as const) {
      expect(await languageOffPath(from)).toBe(to);
    }
    expect(asked).toBe(1);
  });

  it('leaves Ukrainian pages alone without asking, and pages in a language that is on', async () => {
    for (const path of ['/', '/catalog', '/english-lace', '/%E0']) {
      expect(await languageOffPath(path)).toBeUndefined();
    }
    expect(asked).toBe(0);
    api = ['uk', 'en'];
    expect(await languageOffPath('/en/catalog')).toBeUndefined();
  });

  it('asks again after five minutes, or at once when staff changed something', async () => {
    expect(await languageOffPath('/en')).toBe('/');
    api = ['uk', 'en'];
    later(299);
    expect(await languageOffPath('/en')).toBe('/');
    later(2);
    expect(await languageOffPath('/en')).toBeUndefined();
    api = ['uk'];
    countCatalogChange();
    expect(await languageOffPath('/en')).toBe('/');
  });

  it('keeps the last answer while the API is down, and counts all as on before the first', async () => {
    api = 'down';
    expect(await languageOffPath('/en')).toBeUndefined();
    expect(await languageOffPath('/en')).toBeUndefined();
    expect(asked).toBe(1);
    api = ['uk'];
    later(11);
    expect(await languageOffPath('/en')).toBe('/');
    api = 'down';
    later(301);
    expect(await languageOffPath('/en')).toBe('/');
  });
});
