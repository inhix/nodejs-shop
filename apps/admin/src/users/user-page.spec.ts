import type { AdminOrderList, AdminUser } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { manageUser } from './user-actions';
import { UserForms } from './user-forms';
import { UserOrders } from './user-orders';
import { userRefusalOf } from './user-state';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const ID = '01937a5e-0000-7000-8000-000000000001';
const PERSON: AdminUser = {
  id: ID,
  email: 'olena@example.com',
  firstName: 'Олена',
  lastName: 'Коваль',
  role: 'staff',
  locale: 'uk',
  emailVerified: true,
  secondFactor: true,
  createdAt: '2026-12-23T22:30:00.000Z',
  deletedAt: null,
};
const words = messages.User;

function html(element: ReturnType<typeof createElement>): string {
  const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children: element };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
}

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
  return manageUser({}, form);
}

describe('manageUser', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  it('sends each action to its own route and loads the page again', async () => {
    const sent = stubApi(() => new Response(null, { status: 204 }));
    expect(await run({ id: ID, action: 'sessions', role: 'admin' })).toEqual({
      action: 'sessions',
      result: 'done',
    });
    expect(await run({ id: ID, action: 'secondFactor' })).toEqual({
      action: 'secondFactor',
      result: 'done',
    });
    expect(sent).toEqual([
      { call: `DELETE /admin/users/${ID}/sessions`, body: null },
      { call: `DELETE /admin/users/${ID}/second-factor`, body: null },
    ]);
    const role = stubApi(() => Response.json(PERSON));
    expect(await run({ id: ID, action: 'role', role: 'staff' })).toEqual({
      action: 'role',
      result: 'done',
    });
    expect(role).toEqual([{ call: `PUT /admin/users/${ID}/role`, body: { role: 'staff' } }]);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('sends nothing for an unknown action, person or role', async () => {
    const sent = stubApi(() => Response.json({}));
    const wrong: Record<string, string>[] = [
      { id: ID, action: 'promote' },
      { id: 'me', action: 'sessions' },
      { id: ID, action: 'role', role: 'owner' },
    ];
    for (const fields of wrong) {
      expect(await run(fields)).toMatchObject({ result: 'generic' });
    }
    expect(sent).toEqual([]);
  });

  it('deletes an account only with an email typed, and says when it is another one (#597)', async () => {
    const sent = stubApi(() => new Response(null, { status: 204 }));
    const typed = { id: ID, action: 'delete', email: ' Olena@example.com ' };
    expect(await run(typed)).toEqual({ action: 'delete', result: 'done' });
    expect(await run({ ...typed, email: '' })).toEqual({
      action: 'delete',
      result: 'email_mismatch',
    });
    expect(sent).toEqual([
      { call: `POST /admin/users/${ID}/deletion`, body: { email: 'olena@example.com' } },
    ]);
    const errors = [{ in: 'body', pointer: '/email', code: 'email_mismatch', detail: 'x' }];
    const problem = { type: 'about:blank', title: 'x', status: 400, instance: '/x', errors };
    stubApi(() => Response.json({ ...problem, code: 'validation_error' }, { status: 400 }));
    expect(await run(typed)).toEqual({ action: 'delete', result: 'email_mismatch' });
  });

  it('says why the shop refused', async () => {
    const problem = { type: 'about:blank', title: 'x', status: 409, instance: '/x' };
    stubApi(() => Response.json({ ...problem, code: 'last_admin' }, { status: 409 }));
    expect(await run({ id: ID, action: 'role', role: 'staff' })).toEqual({
      action: 'role',
      result: 'last_admin',
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(userRefusalOf('something_new')).toBe('generic');
    expect(Object.keys(words.refusals)).toContain('last_admin');
  });
});

describe('UserForms', () => {
  const forms = (user: AdminUser, own = false) => html(createElement(UserForms, { user, own }));

  it('offers a colleague every action, with the present role chosen', () => {
    const shown = forms(PERSON);
    for (const { button } of [words.role, words.sessions, words.secondFactor]) {
      expect(shown).toContain(button);
    }
    expect(shown).toContain('<input type="hidden" name="role" value="staff"/>');
  });

  it('offers no staff role before the email is confirmed, but still takes one away', () => {
    const unconfirmed = { ...PERSON, emailVerified: false, secondFactor: false };
    const customer = forms({ ...unconfirmed, role: 'customer' });
    expect(customer).toContain(words.role.notYet);
    expect(customer).not.toContain(words.role.button);
    expect(customer).not.toContain(words.secondFactor.button);
    expect(forms(unconfirmed)).toContain(words.role.button);
  });

  it('leaves one’s own role and second factor alone', () => {
    const shown = forms({ ...PERSON, role: 'admin' }, true);
    expect(shown).toContain(words.own);
    expect(shown).toContain(words.sessions.ownQuestion);
    expect(shown).not.toContain(words.role.button);
    expect(shown).not.toContain(words.secondFactor.button);
  });
});

describe('a deleted account (#597)', () => {
  it('is offered for customers only, and has no actions afterwards', () => {
    const forms = (user: AdminUser) => html(createElement(UserForms, { user, own: false }));
    const customer: AdminUser = { ...PERSON, role: 'customer', secondFactor: false };
    expect(forms(PERSON)).not.toContain(words.delete.button);
    expect(forms(customer)).toContain(words.delete.button);
    const gone = forms({ ...customer, deletedAt: '2026-12-26T10:00:00.000Z' });
    expect(gone).toContain(words.deleted);
    for (const { button } of [words.role, words.sessions, words.delete]) {
      expect(gone).not.toContain(button);
    }
  });
});

describe('UserOrders', () => {
  const orders = (loaded: Loaded<AdminOrderList>) =>
    html(createElement(UserOrders, { email: PERSON.email, loaded }));
  const order: AdminOrderList['items'][number] = {
    id: ID,
    number: 1042,
    status: 'paid',
    paymentMethod: 'card',
    placedAt: '2026-12-23T22:30:00.000Z',
    total: { amount: 50_000, currency: 'UAH' },
    itemCount: 1,
    hasCustomerNote: false,
    hasStaffNote: false,
    customer: { lastName: 'Коваль', firstName: 'Олена', phone: '+380501234567' },
    city: null,
    shipment: null,
  };

  it('links to each order, and to all of them only when there are more', () => {
    const few = orders({ ok: true, data: { items: [order], nextCursor: null } });
    expect(few).toContain(`/orders/${ID}`);
    expect(few).not.toContain(words.allOrders);
    const many = orders({ ok: true, data: { items: [order], nextCursor: 'abc' } });
    expect(many).toContain('/orders?view=all&amp;q=olena%40example.com');
  });

  it('says when there are none or they cannot be loaded', () => {
    expect(orders({ ok: true, data: { items: [], nextCursor: null } })).toContain(words.noOrders);
    expect(orders({ ok: false, error: { status: 503, code: 'unavailable' } })).toContain(
      words.ordersUnavailable,
    );
  });
});
