import { supportRequestListQuerySchema } from '@shop/contracts';
import type { SupportRequest } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { changeRequest } from './request-actions';
import { RequestDetails } from './request-details';
import { RequestResults } from './request-results';
import { stepsFor } from './request-state';
import { RequestSteps } from './request-steps';
import { PAGE_SIZE, parseRequestsView, requestsHref } from './requests-view';
import type { RequestsView } from './requests-view';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const ID = '01937a5e-0000-7000-8000-000000000001';
const ME = { id: '01937a5e-0000-7000-8000-00000000000a', name: 'Тест Анна' };
const COLLEAGUE = { id: '01937a5e-0000-7000-8000-00000000000b', name: 'Тест Борис' };
const REQUEST: SupportRequest = {
  id: ID,
  kind: 'message',
  status: 'waiting',
  version: 1,
  createdAt: '2027-01-02T10:00:00.000Z',
  doneAt: null,
  orderNumber: 100_123,
  name: 'Олена Коваль',
  email: 'olena&co@example.com',
  message: 'Чи є <b>льон</b>?\nДякую!',
  locale: 'uk',
  assignee: null,
};

function html(element: ReactElement): string {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'uk',
      messages,
      timeZone: 'Europe/Kyiv',
      children: element,
    }),
  ).replaceAll(/[\u00a0\u202f]/g, ' ');
}

describe('the address of the list', () => {
  it('is read back as the same view, and is always a query the API accepts', () => {
    const views: RequestsView[] = [{ state: 'open' }, { state: 'done', cursor: 'a-b' }];
    for (const view of views) {
      const url = new URL(requestsHref(view), 'http://admin.test');
      expect(parseRequestsView(Object.fromEntries(url.searchParams))).toEqual(view);
      expect(supportRequestListQuerySchema.parse({ limit: PAGE_SIZE, ...view })).toMatchObject(
        view,
      );
    }
    expect(parseRequestsView({ state: 'maybe', cursor: 'ні' })).toEqual({ state: 'open' });
  });
});

describe('what can be done with a request', () => {
  const keys = (request: Pick<SupportRequest, 'status' | 'assignee'>) =>
    stepsFor(request, ME.id).map(({ key }) => key);

  it('depends on whether anybody is on it, and who', () => {
    expect(keys(REQUEST)).toEqual(['take', 'finish']);
    expect(keys({ status: 'taken', assignee: ME })).toEqual(['finish', 'giveBack']);
    expect(keys({ status: 'taken', assignee: COLLEAGUE })).toEqual(['takeOver']);
    expect(keys({ status: 'done', assignee: null })).toEqual(['reopen']);
  });

  it('sends the version the page was made with', () => {
    const form = html(createElement(RequestSteps, { request: REQUEST, userId: ME.id }));
    expect(form).toContain('name="version" value="1"');
    expect(form).toContain(messages.Request.steps.take);
  });
});

describe('a request', () => {
  it('shows the message as text, and leads to the customer and the order', () => {
    const page = html(createElement(RequestDetails, { request: REQUEST }));
    expect(page).toContain('Чи є &lt;b&gt;льон&lt;/b&gt;?\nДякую!');
    // An address may hold characters a link would read as its own.
    expect(page).toContain('href="mailto:olena%26co%40example.com"');
    expect(page).toContain('href="/orders?view=all&amp;q=100123"');
    expect(page).toContain(messages.Request.typed);
  });

  it('is a row of the list with who took it', () => {
    const { email, message, locale, version, doneAt, ...summary } = REQUEST;
    expect([email, locale, version, doneAt]).toHaveLength(4);
    const data = {
      items: [{ ...summary, excerpt: message, status: 'taken' as const, assignee: COLLEAGUE }],
      nextCursor: 'next',
    };
    const page = html(
      createElement(RequestResults, { view: { state: 'open' }, loaded: { ok: true, data } }),
    );
    expect(page).toContain(`href="/requests/${ID}"`);
    expect(page).toContain('Тест Борис');
    expect(page).toContain('02.01.2027, 12:00');
    expect(page).toContain('href="/requests?cursor=next"');
  });
});

describe('changing a request', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    refresh.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function form(change: Record<string, string> = {}): FormData {
    const data = new FormData();
    const fields = { id: ID, version: '1', status: 'taken', ...change };
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  }

  it('asks the API and shows the page again', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ ...REQUEST, status: 'taken', version: 2, assignee: ME }),
    );

    expect(await changeRequest({}, form())).toEqual({});

    const request = fetchMock.mock.calls[0]?.[0] as Request;
    expect([request.method, request.url]).toEqual([
      'PUT',
      `http://api.test/admin/support-requests/${ID}/status`,
    ]);
    expect(await request.json()).toEqual({ version: 1, status: 'taken' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('says that a colleague was faster, and shows the page as it is now', async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        {
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          instance: '/x',
          code: 'stale_version',
        },
        { status: 409, headers: { 'content-type': 'application/problem+json' } },
      ),
    );
    expect(await changeRequest({}, form())).toEqual({ problem: 'stale_version' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('sends nothing that is not a request’s step', async () => {
    const wrong: Record<string, string>[] = [{ id: 'x' }, { status: 'deleted' }, { version: '' }];
    for (const change of wrong) {
      expect(await changeRequest({}, form(change))).toEqual({ problem: 'generic' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
