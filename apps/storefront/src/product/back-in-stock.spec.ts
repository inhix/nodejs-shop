import type { Locale } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import uk from '../../messages/uk.json';
import { askForBackInStock, myEmail, stopBackInStock } from './back-in-stock-actions';
import { BackInStockForm } from './back-in-stock-form';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('../api-client', () => ({ getApiClient: () => Promise.resolve({ GET: get, POST: post }) }));

const VARIANT_ID = '01937a5e-0000-7000-8000-000000000001';
const answer = (status: number, code?: string) => ({
  ...(code !== undefined && {
    error: { type: 'about:blank', title: 'No', status, code, instance: '/', requestId: 'r' },
  }),
  response: new Response(null, { status, headers: { 'retry-after': '600' } }),
});

function submit(email: string, locale: Locale = 'uk') {
  const form = new FormData();
  for (const [name, value] of Object.entries({ variantId: VARIANT_ID, email, locale })) {
    form.set(name, value);
  }
  return askForBackInStock({ at: 0 }, form);
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  post.mockResolvedValue(answer(204));
});

describe('asking for an email when a variant is back (#751)', () => {
  it('sends the variant, the address and the language of the page', async () => {
    expect(await submit(' Olena@Example.com ', 'ru')).toMatchObject({
      done: true,
      values: { email: 'olena@example.com' },
    });
    expect(post).toHaveBeenCalledExactlyOnceWith('/store/back-in-stock-requests', {
      body: { variantId: VARIANT_ID, email: 'olena@example.com', locale: 'ru' },
    });
  });

  it('keeps a wrong address in the field, without a call', async () => {
    expect(await submit('olena')).toMatchObject({
      fieldErrors: { email: 'invalid_format' },
      values: { email: 'olena' },
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('says when it is in stock already, and how long to wait after too many', async () => {
    post.mockResolvedValueOnce(answer(409, 'in_stock'));
    expect(await submit('a@example.com')).toMatchObject({ formError: 'in_stock' });
    post.mockResolvedValueOnce(answer(429, 'rate_limited'));
    expect(await submit('a@example.com')).toMatchObject({
      formError: 'rate_limited',
      retryAfterMinutes: 10,
    });
  });

  it('works before the page’s scripts load: a form with everything it sends', () => {
    const children = createElement(BackInStockForm, { variantId: VARIANT_ID });
    const props = { locale: 'uk' as const, messages: uk, timeZone: 'Europe/Kyiv', children };
    const html = renderToStaticMarkup(createElement(NextIntlClientProvider, props));
    expect(html).toContain('Повідомити, коли з&#x27;явиться');
    for (const name of ['variantId', 'locale', 'email']) expect(html).toContain(`name="${name}"`);
    expect(html).toContain(`value="${VARIANT_ID}"`);
  });
});

it('myEmail: nothing for a guest or when the API is down', async () => {
  get.mockResolvedValueOnce(answer(401, 'unauthenticated'));
  expect(await myEmail()).toBeNull();
  get.mockRejectedValueOnce(new TypeError('fetch failed'));
  expect(await myEmail()).toBeNull();
});

describe('the link that stops these emails', () => {
  const token = 'v2.abcdefabcdef.abc.def.ghi';

  it('passes the token on', async () => {
    expect(await stopBackInStock(token)).toBe('stopped');
    expect(post).toHaveBeenCalledExactlyOnceWith('/store/back-in-stock-requests/stop', {
      body: { token },
    });
  });

  it('calls a broken link invalid, and an outage an error', async () => {
    expect(await stopBackInStock(null)).toBe('invalid');
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValueOnce(answer(400, 'invalid_stop_token'));
    expect(await stopBackInStock(token)).toBe('invalid');
    post.mockResolvedValueOnce(answer(503, 'database_busy'));
    expect(await stopBackInStock(token)).toBe('error');
  });
});
