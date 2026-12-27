import { adminUserListQuerySchema } from '@shop/contracts';
import type { AdminUser, AdminUserList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { sectionsFor } from '../staff/sections';
import { parseUsersView, toApiQuery, usersHref } from './list-query';
import type { UsersView } from './list-query';
import { UserFilters } from './user-filters';
import { UserResults } from './user-results';

const PERSON: AdminUser = {
  id: '01937a5e-0000-7000-8000-000000000001',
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

/** The rendered HTML, with every kind of space as a plain one. */
function html(element: ReturnType<typeof createElement>): string {
  const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children: element };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props)).replaceAll(
    /[\u00a0\u202f]|&nbsp;/g,
    ' ',
  );
}
const results = (view: UsersView, loaded: Loaded<AdminUserList>) =>
  html(createElement(UserResults, { view, loaded }));
const page = (items: AdminUser[], nextCursor: string | null = null) =>
  ({ ok: true, data: { items, nextCursor } }) as const;

describe('the users page address', () => {
  it('shows staff unless asked for customers, and leaves out what makes no sense', () => {
    expect(parseUsersView({})).toEqual({ view: 'staff' });
    expect(parseUsersView({ view: 'customers', q: ' Коваль ', cursor: 'a-b_c' })).toEqual({
      view: 'customers',
      q: 'Коваль',
      cursor: 'a-b_c',
    });
    expect(
      parseUsersView({ view: 'owners', q: 'x'.repeat(255), cursor: 'не курсор', role: 'admin' }),
    ).toEqual({ view: 'staff' });
  });

  it('is read back as the same view, and is always a query the API accepts', () => {
    const views: UsersView[] = [
      { view: 'staff' },
      { view: 'customers' },
      { view: 'staff', q: 'олена & ко', cursor: 'abc' },
    ];
    for (const view of views) {
      const url = new URL(usersHref(view), 'http://admin.test');
      expect(parseUsersView(Object.fromEntries(url.searchParams))).toEqual(view);
      const query = adminUserListQuerySchema.parse({ ...toApiQuery(view), limit: '40' });
      expect(query.role).toEqual(view.view === 'staff' ? ['staff', 'admin'] : ['customer']);
    }
  });
});

describe('UserFilters', () => {
  it('takes a search along to the other tab, but not the page', () => {
    const shown = html(
      createElement(UserFilters, { view: { view: 'staff', q: 'olena', cursor: 'abc' } }),
    );
    expect(shown).toContain('href="/users?view=customers&amp;q=olena"');
    expect(shown).not.toContain('cursor=');
  });
});

describe('UserResults', () => {
  it("shows staff's role, email and second factor", () => {
    const shown = results({ view: 'staff' }, page([PERSON]));
    for (const text of [
      'Коваль Олена',
      'olena@example.com',
      'Працівник<',
      'пошта підтверджена',
      'другий фактор увімкнено',
      '24.12.2026, 00:30',
    ]) {
      expect(shown).toContain(text);
    }
    const missing = { ...PERSON, emailVerified: false, secondFactor: false };
    const without = results({ view: 'staff' }, page([missing]));
    expect(without).toContain('пошта не підтверджена');
    expect(without).toContain('другий фактор вимкнено');
  });

  it('says nothing about a second factor or role for customers', () => {
    const customer = { ...PERSON, role: 'customer', secondFactor: false } as const;
    const shown = results({ view: 'customers' }, page([customer]));
    expect(shown).toContain('Коваль Олена');
    expect(shown.toLowerCase()).not.toContain('фактор');
    expect(shown).not.toContain('Роль');
  });

  it('pages within the view, and says why there is nobody', () => {
    const more = results({ view: 'customers', q: 'ко' }, page([PERSON], 'next1'));
    expect(more).toContain('view=customers&amp;q=%D0%BA%D0%BE&amp;cursor=next1');
    expect(results({ view: 'staff', q: 'x' }, page([]))).toContain('вкладці «Покупці»');
    expect(results({ view: 'customers', q: 'x' }, page([]))).toContain('вкладці «Працівники»');
    expect(results({ view: 'customers' }, page([]))).toContain('Тут ще нікого немає');
    expect(results({ view: 'staff', cursor: 'abc' }, page([]))).toContain('Більше нікого немає');
    const down = { ok: false, error: { status: 503, code: 'unavailable' } } as const;
    expect(results({ view: 'staff' }, down)).toContain('Не вдалося завантажити');
  });
});

describe('the sidebar', () => {
  it('has users, reports and settings for administrators only', () => {
    const keys = (role: AdminUser['role']) => sectionsFor(role).map(({ key }) => key);
    for (const key of ['users', 'reports', 'settings']) {
      expect(keys('admin')).toContain(key);
      expect(keys('staff')).not.toContain(key);
    }
    expect(keys('staff')).toContain('orders');
  });
});
