import type { Locale } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import { CheckoutForm } from './checkout-form';

/** What the two server actions answered last; the form's state before any answer without them. */
const answers = vi.hoisted((): { order?: object; discount?: object } => ({}));

const actions = vi.hoisted(() => ({ placeOrder: () => undefined, applyDiscount: () => undefined }));
vi.mock('./order-actions', () => ({ placeOrder: actions.placeOrder }));
vi.mock('./discount-actions', () => ({ applyDiscount: actions.applyDiscount }));
vi.mock('react', async (original) => ({
  ...(await original<typeof React>()),
  useActionState: (action: unknown, initial: object) => {
    const answer = action === actions.placeOrder ? answers.order : answers.discount;
    return [answer ?? initial, () => undefined, false];
  },
}));
vi.mock('../i18n/navigation', () => ({
  Link: ({ href, ...rest }: { href: string | { pathname: string; query: object } }) => {
    const url =
      typeof href === 'string'
        ? href
        : `${href.pathname}?${new URLSearchParams({ ...href.query }).toString()}`;
    return createElement('a', { href: url, ...rest });
  },
  useRouter: () => ({ replace: () => undefined }),
}));

/** The note's part of the form. */
const noteOf = (page: string) => /<details.*?<\/details>/s.exec(page)?.[0] ?? '';

const money = (amount: number) => ({ amount, currency: 'UAH' });
const applied = {
  at: 100,
  applied: {
    code: 'SUMMER10',
    subtotal: money(50_000),
    discount: money(5_000),
    total: money(45_000),
  },
};

function html(
  props: Partial<React.ComponentProps<typeof CheckoutForm>> = {},
  locale: Locale = 'uk',
) {
  const form = createElement(CheckoutForm, {
    blocked: false,
    session: 'guest',
    prefill: {},
    options: { cardProviders: ['monobank'], cashOnDelivery: true },
    samplesOnly: false,
    expected: money(50_000),
    initialKey: 'checkout-key-0001',
    summary: null,
    ...props,
  });
  const messages = locale === 'uk' ? uk : en;
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale,
      messages,
      timeZone: 'Europe/Kyiv',
      children: form,
    }),
  ).replaceAll(/[\u00a0\u202f]|&nbsp;/g, ' ');
}

const hidden = (page: string, name: string) =>
  new RegExp(`<input type="hidden" name="${name}" value="([^"]*)"`).exec(page)?.[1];
/** The discount fields' tags: one above the button on phones, one in the summary. */
const codeFields = (page: string) => page.match(/<input[^>]*name="code"[^>]*>/g) ?? [];

beforeEach(() => {
  delete answers.order;
  delete answers.discount;
});

describe('the branch of the last order (#753)', () => {
  const last = {
    city: { id: '0193b6d0-0000-7000-8000-00000000c001', name: 'Тестоград', region: 'Київська' },
    point: {
      id: '0193b6d0-0000-7000-8000-00000000b001',
      kind: 'branch' as const,
      number: '1',
      name: 'Відділення №1: вул. Тестова, 1',
      shortAddress: 'Тестоград, Тестова, 1',
      postalCode: null,
      maxWeightKg: null,
      schedule: null,
      latitude: null,
      longitude: null,
    },
  };

  it('is chosen already and goes with the order; without one the city is asked', () => {
    const page = html({ lastDelivery: last });
    expect(hidden(page, 'pickupPointId')).toBe(last.point.id);
    expect(page).toContain('Вибрано: Відділення №1');
    expect(page).toContain('Вибрати інше відділення');
    expect(page).not.toContain('role="combobox"');

    const empty = html();
    expect(hidden(empty, 'pickupPointId')).toBe('');
    expect(empty).toContain('role="combobox"');
  });

  it('does not rule cash on delivery out when it is a locker: that choice drops it', () => {
    const page = html({ lastDelivery: { ...last, point: { ...last.point, kind: 'locker' } } });
    expect(hidden(page, 'pickupPointId')).toBe(last.point.id);
    expect(page).not.toMatch(/<input[^>]*value="cod"[^>]*disabled/);
    expect(page).not.toMatch(/<input[^>]*disabled[^>]*value="cod"/);
  });
});

describe('CheckoutForm', () => {
  it('shows a phone the discount field and the total right before the button (#430 P17)', () => {
    const page = html();
    const [left = '', aside = ''] = page.split('<aside');
    const parts = ['name="payment"', 'name="code"', 'До сплати', '500,00 ₴', 'type="submit" form'];
    const places = parts.map((part) => left.lastIndexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    // Only below the width where the summary stands beside the form, which keeps both.
    expect(left).toContain('<div class="lg:hidden"><form');
    expect(left).toMatch(/<div class="[^"]*lg:hidden"><span>До сплати/);
    expect(aside).toContain('<div class="max-lg:hidden"><form');
    expect(aside).toContain('name="code"');
    expect(aside).toContain('До сплати');
  });

  it('ties the button to the checkout form, which it is outside of', () => {
    const page = html();
    const formId = /<form id="([^"]+)"/.exec(page)?.[1];
    expect(formId).toBeDefined();
    expect(page).toContain(`type="submit" form="${formId ?? ''}"`);
    // Forms cannot be nested: the discount's own form starts after the checkout's ends.
    expect(page.indexOf('</form>')).toBeLessThan(page.indexOf('name="code"'));
  });

  it('gives the two discount fields different ids', () => {
    const ids = codeFields(html()).map((field) => / id="([^"]+)"/.exec(field)?.[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('shows and sends the total with the discount', () => {
    answers.discount = applied;
    const page = html();
    expect(hidden(page, 'expectedAmount')).toBe('45000');
    expect(hidden(page, 'discountCode')).toBe('SUMMER10');
    expect(page.split('<aside')[0]).toContain('450,00 ₴');
    expect(page).toContain('Прибрати промокод SUMMER10');
  });

  it('keeps the changed total after another refusal (#430 P9)', () => {
    answers.discount = applied;
    answers.order = {
      at: 200,
      key: 'k',
      formError: 'cod_limit',
      discount: { code: 'SUMMER10', total: money(48_600) },
    };
    expect(hidden(html(), 'expectedAmount')).toBe('48600');
  });

  it('leaves a refused code in its field, with the reason (#430 P11)', () => {
    answers.discount = { at: 100, error: 'discount_code_invalid', refusedCode: 'SUMER10' };
    const page = html();
    expect(codeFields(page)).toHaveLength(2);
    for (const field of codeFields(page)) expect(field).toContain('value="SUMER10"');
    expect(page).toContain('Такого промокоду немає або він не діє.');
  });

  it.each<[Locale, string, string]>([
    ['uk', 'Ваш сеанс завершився', 'Увійти'],
    ['en', 'Your session has ended', 'Sign in'],
  ])('offers signing in again after the session ended: %s (#430 P15)', (locale, text, link) => {
    const page = html({ blocked: true, session: 'ended' }, locale);
    expect(page).toContain(text);
    expect(page).toMatch(new RegExp(`<a href="/login\\?next=%2Fcheckout"[^>]*>${link}</a>`));
  });

  it('sends a visitor with an empty cart to the cart', () => {
    expect(html({ blocked: true })).toContain('href="/cart?from=checkout"');
  });
});

describe('the note on the order (#705)', () => {
  it('is folded away, and open again after a refusal with what was typed', () => {
    expect(noteOf(html())).toMatch(/^<details>/);
    answers.order = { at: 1, key: 'k', formError: 'cod_limit', values: { customerNote: 'Одним' } };
    expect(noteOf(html())).toMatch(/^<details open="">.*>Одним<\/textarea>/s);
  });
});
