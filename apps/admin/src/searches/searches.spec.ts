import type { AdminSearches } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { changeSearch } from './search-actions';
import { SearchLists } from './search-lists';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const ID = '01937a5e-0000-7000-8000-000000000001';

function stubApi(answer: () => Response) {
  const sent: { call: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const text = await request.text();
    sent.push({
      call: `${request.method} ${new URL(request.url).pathname}`,
      body: text === '' ? null : (JSON.parse(text) as unknown),
    });
    return answer();
  });
  return sent;
}

function run(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return changeSearch({}, form);
}

describe('changeSearch', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  it('hides a search and shows one again, and loads the page again', async () => {
    const sent = stubApi(() => new Response(null, { status: 204 }));
    expect(await run({ query: ' льон ' })).toEqual({
      action: 'hide',
      result: 'done',
      query: 'льон',
    });
    expect(await run({ id: ID, query: 'льон' })).toEqual({
      action: 'show',
      result: 'done',
      query: 'льон',
    });
    expect(sent).toEqual([
      { call: 'POST /admin/searches/hidden', body: { query: 'льон' } },
      { call: `DELETE /admin/searches/hidden/${ID}`, body: null },
    ]);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('sends nothing without a real text, and keeps what was typed', async () => {
    const sent = stubApi(() => Response.json({}));
    expect(await run({ query: 'л', typed: 'yes' })).toEqual({
      action: 'hide',
      invalid: true,
      typed: 'л',
    });
    expect(await run({ query: 'x'.repeat(61), typed: 'yes' })).toMatchObject({ invalid: true });
    expect(await run({ id: 'me' })).toEqual({ action: 'show', result: 'generic' });
    expect(sent).toEqual([]);
  });

  it('says a colleague showed it first', async () => {
    const problem = { type: 'about:blank', title: 'x', status: 404, instance: '/x' };
    stubApi(() => Response.json({ ...problem, code: 'not_found' }, { status: 404 }));
    expect(await run({ id: ID, query: 'льон' })).toMatchObject({ result: 'not_found' });
    expect(refresh).toHaveBeenCalledOnce();
  });
});

describe('SearchLists', () => {
  const lists = (searches: AdminSearches) =>
    renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale: 'uk',
        messages,
        children: createElement(SearchLists, searches),
      }),
    );

  it('names each search on its button', () => {
    const shown = lists({
      popular: [
        { query: 'льон', locale: 'uk', searches: 21 },
        { query: 'linen', locale: 'en', searches: 5 },
      ],
      hidden: [{ id: ID, query: 'бавовна', createdAt: '2026-12-24T10:00:00.000Z' }],
    });
    for (const text of [
      'Приховати: льон',
      'українською · 21 пошук',
      'англійською · 5 пошуків',
      'Показувати знову: бавовна',
    ]) {
      expect(shown).toContain(text);
    }
  });

  it('says when a list is empty', () => {
    const shown = lists({ popular: [], hidden: [] });
    expect(shown).toContain(messages.Searches.noPopular);
    expect(shown).toContain(messages.Searches.noHidden);
  });
});
