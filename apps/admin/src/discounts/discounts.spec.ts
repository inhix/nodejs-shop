import { adminDiscountCodeListQuerySchema } from '@shop/contracts';
import type { AdminDiscountCode } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { createDiscount, deleteDiscount, saveDiscount } from './discount-actions';
import { DiscountDelete } from './discount-delete';
import { DiscountForm } from './discount-form';
import { discountFieldsOf, rulesInput } from './discount-input';
import { DiscountResults } from './discount-results';
import { discountState } from './discount-state';
import { discountsHref, parseDiscountsView, toApiQuery } from './list-query';
import type { DiscountsView } from './list-query';

const { refresh, redirect } = vi.hoisted(() => ({
  refresh: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect ${to}`);
  }),
}));
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const ID = '01937a5e-0000-7000-8000-000000000001';
const CODE: AdminDiscountCode = {
  id: ID,
  code: 'ZYMA10',
  value: { kind: 'percent', percent: 10 },
  minOrder: { amount: 50_050, currency: 'UAH' },
  // 1 December and the end of 31 December in Kyiv.
  startsAt: '2026-11-30T22:00:00.000Z',
  endsAt: '2026-12-31T22:00:00.000Z',
  maxRedemptions: 100,
  redemptionCount: 0,
  used: false,
  active: true,
  note: 'Інстаграм',
  version: 3,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const FIXED = {
  ...CODE,
  value: { kind: 'fixed', amount: 15_000 },
  minOrder: { amount: 0, currency: 'UAH' },
  startsAt: null,
  endsAt: null,
  maxRedemptions: null,
  note: null,
} satisfies AdminDiscountCode;

function html(element: ReturnType<typeof createElement>): string {
  const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children: element };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props)).replaceAll(
    /[\u00a0\u202f]|&nbsp;/g,
    ' ',
  );
}

describe('the discounts page address', () => {
  it('is read back as the same view, and is always a query the API accepts', () => {
    const views: DiscountsView[] = [
      {},
      { q: 'zyma', state: 'on', cursor: 'a-b' },
      { state: 'off' },
    ];
    for (const view of views) {
      const url = new URL(discountsHref(view), 'http://admin.test');
      expect(parseDiscountsView(Object.fromEntries(url.searchParams))).toEqual(view);
      const query = adminDiscountCodeListQuerySchema.parse({ ...toApiQuery(view), limit: '40' });
      expect(query.active).toBe(view.state === undefined ? undefined : view.state === 'on');
    }
    expect(parseDiscountsView({ q: 'x'.repeat(33), state: 'maybe', cursor: 'ні' })).toEqual({});
  });
});

it('discountState: one label, the reason staff can act on first', () => {
  const at = (day: string) => Date.parse(`${day}T12:00:00Z`);
  expect(discountState(CODE, at('2026-12-24'))).toBe('works');
  expect(discountState(CODE, at('2026-11-24'))).toBe('not_started');
  expect(discountState(CODE, Date.parse('2026-12-31T21:59:59Z'))).toBe('works');
  expect(discountState(CODE, Date.parse('2026-12-31T22:00:00Z'))).toBe('ended');
  expect(discountState({ ...CODE, redemptionCount: 100 }, at('2026-12-24'))).toBe('used_up');
  expect(discountState({ ...CODE, active: false }, at('2027-02-01'))).toBe('off');
  expect(discountState({ ...FIXED, redemptionCount: 5000 })).toBe('works');
});

describe('the form’s fields', () => {
  it('hold the days in Kyiv and go back exactly as they were', () => {
    const fields = discountFieldsOf(CODE);
    expect(fields).toMatchObject({
      value: '10',
      minOrder: '500,50',
      startsOn: '2026-12-01',
      endsOn: '2026-12-31',
      maxRedemptions: '100',
      active: 'on',
    });
    expect(discountFieldsOf(FIXED)).toMatchObject({ value: '150', minOrder: '', endsOn: '' });
    const saved = { startsAt: CODE.startsAt ?? '', endsAt: CODE.endsAt ?? '' };
    expect(rulesInput(fields, saved)).toEqual({
      minOrderAmount: 50_050,
      startsAt: CODE.startsAt,
      endsAt: CODE.endsAt,
      maxRedemptions: 100,
      active: true,
      note: 'Інстаграм',
    });
    expect(rulesInput(fields, { startsAt: '', endsAt: '' })).toMatchObject(saved);
  });

  it('keep an hour set by another tool until the day is changed', () => {
    const noon = { startsAt: '', endsAt: '2026-12-31T10:00:00.000Z' };
    const fields = discountFieldsOf({ ...CODE, startsAt: null, endsAt: noon.endsAt });
    expect(rulesInput(fields, noon).endsAt).toBe(noon.endsAt);
    expect(rulesInput({ ...fields, endsOn: '2026-07-01' }, noon).endsAt).toBe(
      '2026-07-01T21:00:00.000Z',
    );
  });
});

interface Sent {
  readonly call: string;
  readonly body: unknown;
}

function stubApi(answer: () => Response): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const text = await request.text();
    const { pathname, search } = new URL(request.url);
    sent.push({
      call: `${request.method} ${pathname}${search}`,
      body: text === '' ? null : (JSON.parse(text) as unknown),
    });
    return answer();
  });
  return sent;
}

const refused = (code: string, status = 409) =>
  Response.json({ type: 'about:blank', title: 'x', status, instance: '/x', code }, { status });

function formOf(fields: Readonly<Record<string, string>>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

describe('the discount actions', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  const NEW = { ...discountFieldsOf(), code: 'zyma-26', value: '15' };
  const EDIT = { ...discountFieldsOf(CODE), id: ID, version: '3' };

  it('creates a code and opens its page', async () => {
    const sent = stubApi(() => Response.json(CODE, { status: 201 }));
    const form = formOf({ ...NEW, kind: 'fixed', value: '1 250,50', endsOn: '2026-12-31' });
    await expect(createDiscount({}, form)).rejects.toThrow(
      `redirect /discounts/${ID}?done=created`,
    );
    expect(sent).toEqual([
      {
        call: 'POST /admin/discount-codes',
        body: {
          code: 'ZYMA-26',
          value: { kind: 'fixed', amount: 125_050 },
          minOrderAmount: 0,
          startsAt: null,
          endsAt: '2026-12-31T22:00:00.000Z',
          maxRedemptions: null,
          active: true,
          note: null,
        },
      },
    ]);
  });

  it('says what is wrong at each field, and sends nothing', async () => {
    const sent = stubApi(() => Response.json(CODE));
    const wrong = {
      code: 'зима',
      value: '10,5',
      minOrder: 'багато',
      startsOn: '2026-13-01',
      endsOn: 'завтра',
      maxRedemptions: '0',
      note: 'x'.repeat(201),
    };
    expect((await createDiscount({}, formOf({ ...NEW, ...wrong }))).errors).toEqual({
      code: 'code_format',
      value: 'percent_range',
      minOrder: 'amount_format',
      startsOn: 'day_format',
      endsOn: 'day_format',
      maxRedemptions: 'uses_format',
      note: 'note_invalid',
    });
    const fixed = { ...NEW, kind: 'fixed', value: '0' };
    expect((await createDiscount({}, formOf(fixed))).errors).toEqual({ value: 'amount_format' });
    expect((await createDiscount({}, formOf({ ...NEW, kind: 'gift' }))).errors).toEqual({
      kind: 'kind_required',
    });
    const backwards = { ...NEW, startsOn: '2026-12-02', endsOn: '2026-12-01' };
    expect((await createDiscount({}, formOf(backwards))).errors).toEqual({ endsOn: 'ends_before' });
    expect(sent).toEqual([]);
  });

  it('says at the code that it is taken, and keeps what was typed', async () => {
    stubApi(() => refused('discount_code_taken'));
    expect(await createDiscount({}, formOf(NEW))).toEqual({
      errors: { code: 'discount_code_taken' },
      typed: NEW,
    });
  });

  it('leaves out what a used code takes off, and loads the page again', async () => {
    const sent = stubApi(() => Response.json(CODE));
    const used = formOf({ ...EDIT, active: 'off' });
    for (const name of ['code', 'kind', 'value']) used.delete(name);
    expect(await saveDiscount({}, used)).toEqual({ saved: true });
    expect(sent[0]?.call).toBe(`PATCH /admin/discount-codes/${ID}`);
    expect(sent[0]?.body).toMatchObject({ version: 3, active: false });
    expect(sent[0]?.body).not.toHaveProperty('value');
    await saveDiscount({}, formOf(EDIT));
    expect(sent[1]?.body).toHaveProperty('value', { kind: 'percent', percent: 10 });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('says why a change was refused', async () => {
    for (const code of ['stale_version', 'discount_code_used'] as const) {
      stubApi(() => refused(code));
      expect(await saveDiscount({}, formOf(EDIT))).toMatchObject({ problem: code });
      expect(await deleteDiscount({}, formOf({ id: ID, version: '3' }))).toEqual({ problem: code });
    }
  });

  it('deletes and goes back to the list', async () => {
    const sent = stubApi(() => new Response(null, { status: 204 }));
    await expect(deleteDiscount({}, formOf({ id: ID, version: '3' }))).rejects.toThrow(
      'redirect /discounts?done=deleted',
    );
    expect(sent[0]?.call).toBe(`DELETE /admin/discount-codes/${ID}?version=3`);
  });
});

describe('the pages', () => {
  const results = (items: AdminDiscountCode[], view: DiscountsView = {}) =>
    html(
      createElement(DiscountResults, {
        view,
        loaded: { ok: true, data: { items, nextCursor: null } },
      }),
    );

  it('list each code with its rules in words', () => {
    const shown = results([CODE, { ...FIXED, redemptionCount: 7 }]);
    for (const text of [
      `/discounts/${ID}`,
      'ZYMA10',
      'Інстаграм',
      '−10%',
      'від 500,50 ₴',
      '01.12.2026 – 31.12.2026',
      '0 з 100',
      '−150,00 ₴',
      'без обмежень',
      'використано: 7',
    ]) {
      expect(shown).toContain(text);
    }
    expect(results([])).toContain(messages.Discounts.empty);
    expect(results([], { q: 'x' })).toContain(messages.Discounts.notFound);
  });

  it('offer the value and deleting only while a code is unused', () => {
    const words = messages.DiscountForm;
    const page = (code: AdminDiscountCode) =>
      html(createElement(DiscountForm, { code })) + html(createElement(DiscountDelete, { code }));
    expect(page(CODE)).toContain('name="value"');
    expect(page(CODE)).toContain(words.delete.confirm);
    const used = page({ ...CODE, used: true });
    expect(used).toContain(words.usedNote);
    expect(used).toContain(words.delete.used);
    expect(used).not.toContain('name="kind"');
    expect(used).not.toContain(words.delete.confirm);
  });
});
