import type { AdminContactLinks, ContactNetwork } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { saveContactLinks } from './contact-links-actions';
import { ContactLinksForm } from './contact-links-form';
import { moved, rowsOf } from './contact-links-state';
import type { ContactRow } from './contact-links-state';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const row = (network: ContactNetwork, value = '', shown = true): ContactRow => ({
  network,
  value,
  shown,
});
const SAVED: AdminContactLinks = {
  version: 3,
  links: [
    { network: 'telegram', value: 'shop_name', hidden: true },
    { network: 'tiktok', value: 'https://www.tiktok.com/@shop', hidden: false },
  ],
};
const order = (rows: readonly ContactRow[]) => rows.map(({ network }) => network);

describe('saveContactLinks (#685)', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  function stubApi(answer: () => Response) {
    const sent: { call: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push({
        call: `${request.method} ${new URL(request.url).pathname}`,
        body: await request.json(),
      });
      return answer();
    });
    return sent;
  }

  it('sends the filled rows in their order, and loads the page again', async () => {
    const sent = stubApi(() => Response.json({ links: [], version: 4 }));
    const rows = [row('telegram', ' @shop_name ', false), row('viber'), row('tiktok', '  ')];
    expect(await saveContactLinks({}, { version: 3, rows })).toEqual({ result: 'done' });
    expect(sent).toEqual([
      {
        call: 'PUT /admin/contact-links',
        body: { version: 3, links: [{ network: 'telegram', value: '@shop_name', hidden: true }] },
      },
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('names every wrong row and sends nothing', async () => {
    const sent = stubApi(() => Response.json({}));
    const rows = [row('instagram', 'https://evil.example/shop'), row('viber', '0501234567')];
    expect(
      await saveContactLinks({}, { version: 3, rows: [...rows, row('telegram', 'a')] }),
    ).toEqual({ result: 'invalid', invalid: ['instagram', 'telegram'] });
    const twice = [row('telegram', 'shop_name'), row('telegram', 'shop_name')];
    expect(await saveContactLinks({}, { version: 3, rows: twice })).toEqual({ result: 'generic' });
    expect(await saveContactLinks({}, { version: 0, rows: [] })).toEqual({ result: 'generic' });
    expect(sent).toEqual([]);
  });

  it('does not load a colleague’s newer list under what was typed', async () => {
    const problem = { type: 'about:blank', title: 'x', status: 409, instance: '/x' };
    stubApi(() => Response.json({ ...problem, code: 'stale_version' }, { status: 409 }));
    expect(await saveContactLinks({}, { version: 3, rows: [] })).toEqual({
      result: 'stale_version',
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('the rows', () => {
  it('start with the saved links, then every other network', () => {
    expect(rowsOf(SAVED).slice(0, 2)).toEqual([
      row('telegram', 'shop_name', false),
      row('tiktok', 'https://www.tiktok.com/@shop'),
    ]);
    expect(order(rowsOf(SAVED)).slice(2)).toEqual(['instagram', 'facebook', 'youtube', 'viber']);
  });

  it('move among their own kind, and not past its edge', () => {
    const rows = [row('instagram'), row('viber'), row('tiktok'), row('telegram')];
    expect(order(moved(rows, 'tiktok', -1))).toEqual(['tiktok', 'viber', 'instagram', 'telegram']);
    expect(order(moved(rows, 'viber', 1))).toEqual(['instagram', 'telegram', 'tiktok', 'viber']);
    expect(moved(rows, 'instagram', -1)).toEqual(rows);
    expect(moved(rows, 'telegram', 1)).toEqual(rows);
  });
});

describe('ContactLinksForm', () => {
  it('offers to try out a link, and only a real one', () => {
    const shown = renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale: 'uk',
        messages,
        children: createElement(ContactLinksForm, { links: SAVED }),
      }),
    );
    expect(shown).toContain('href="https://t.me/shop_name"');
    expect(shown).toContain('href="https://www.tiktok.com/@shop"');
    expect(shown.match(/target="_blank"/g)).toHaveLength(2);
    expect(shown.match(/type="checkbox"/g)).toHaveLength(6);
    expect(shown.match(/checked=""/g)).toHaveLength(5);
  });
});
