import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { chooseLanguage } from './language-actions';
import type { StaffLanguage } from './languages';

const TOKEN = 'b'.repeat(43);
const state = vi.hoisted(() => ({ sets: [] as { name: string; value: string }[] }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (name === '__Host-session' ? { name, value: TOKEN } : undefined),
      set: (name: string, value: string) => {
        state.sets.push({ name, value });
      },
    }),
}));

describe('chooseLanguage (#729)', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    state.sets = [];
  });

  it('keeps the language on the account and on this device', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push([request.method, new URL(request.url).pathname, await request.json()]);
      return Response.json({});
    });

    await chooseLanguage('ru');

    expect(sent).toEqual([['PATCH', '/me', { locale: 'ru' }]]);
    expect(state.sets).toEqual([{ name: '__Host-language', value: 'ru' }]);
  });

  it('changes this device when the API cannot be reached', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));

    await chooseLanguage('ru');

    expect(state.sets).toEqual([{ name: '__Host-language', value: 'ru' }]);
  });

  it('takes nothing but a language of the admin from the browser', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push(await request.json());
      return Response.json({});
    });

    await chooseLanguage('<script>' as StaffLanguage);

    expect(sent).toEqual([{ locale: 'uk' }]);
    expect(state.sets).toEqual([{ name: '__Host-language', value: 'uk' }]);
  });
});
