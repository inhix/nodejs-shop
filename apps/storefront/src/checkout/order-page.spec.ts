import type { Order } from '@shop/contracts';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import uk from '../../messages/uk.json';
import OrderPage from '../app/[locale]/orders/[id]/page';
import { parseSkipped } from '../cart/reorder';
import { ReorderNotice } from '../cart/reorder-notice';
import { OrderLinkNotice } from './order-email-link';
import { CancelQuestion } from './order-forms';

const state = vi.hoisted((): { found: unknown } => ({ found: null }));

vi.mock('./order-access', () => ({ getOrder: () => Promise.resolve(state.found) }));
vi.mock('next-intl/server', () => ({
  getLocale: () => Promise.resolve('uk'),
  getTranslations: (namespace: 'Order') =>
    Promise.resolve(createTranslator({ locale: 'uk', messages: uk, namespace })),
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ refresh: () => undefined }),
}));

const ID = '0193b6d0-0000-7000-8000-000000000001';
const uah = (amount: number) => ({ amount, currency: 'UAH' as const });

function order(status: Order['status'], payment: Order['payment']['state']): Order {
  return {
    id: ID,
    number: 100_001,
    status,
    paymentMethod: 'card',
    placedAt: '2026-12-22T10:00:00.000Z',
    paymentDueAt: null,
    items: [],
    subtotal: uah(0),
    discount: uah(0),
    shipping: uah(0),
    total: uah(0),
    delivery: null,
    payment: { state: payment },
    timeline: [{ status, at: '2026-12-22T10:00:00.000Z' }],
  };
}

function html(element: ReactElement): string {
  const props = { locale: 'uk' as const, messages: uk, timeZone: 'Europe/Kyiv', children: element };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
}

/** The order page as the server sends it. */
async function page(found: unknown, query: Record<string, string> = {}): Promise<string> {
  state.found = found;
  return html(
    await OrderPage({
      params: Promise.resolve({ locale: 'uk', id: ID }),
      searchParams: Promise.resolve(query),
    }),
  );
}

afterEach(() => {
  state.found = null;
});

describe('the order page', () => {
  it('says nothing about paying for a cancelled order (#430 P8)', async () => {
    const cancelled = await page({ ok: true, data: order('cancelled', 'not_started') });
    expect(cancelled).toContain(uk.Order.status.cancelled);
    expect(cancelled).not.toContain(uk.Order.payment.not_started);
  });

  it('says when the order comes from an earlier try, with its choices (#477 V9)', async () => {
    const found = { ok: true, data: order('confirmed', 'not_started') };
    expect(await page(found, { placed: 'earlier' })).toContain(uk.Order.placedEarlier);
    expect(await page(found)).not.toContain(uk.Order.placedEarlier);
  });

  it('says where the money of a cancelled order is (#430 P8)', async () => {
    for (const payment of ['refund_pending', 'refunded'] as const) {
      expect(await page({ ok: true, data: order('cancelled', payment) })).toContain(
        uk.Order.payment[payment],
      );
    }
  });
});

describe('the parts of the order page', () => {
  it('sends "Ні" as an answer to the cancel question, not as a link to this page (#430 P6)', () => {
    const question = html(createElement(CancelQuestion, { error: undefined }));
    const buttons = question.match(/<button .*?<\/button>/gs) ?? [];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toMatch(/type="submit".*value="confirm".*Так, скасувати/s);
    expect(buttons[1]).toMatch(/type="submit".*value="back".*Ні/s);
    expect(question).not.toContain('<a ');
  });

  it('offers to try the email link again after an outage, not after a wrong one (#430 P7)', () => {
    const notice = (result: 'refused' | 'unavailable' | null) =>
      html(createElement(OrderLinkNotice, { result, onRetry: () => undefined }));
    expect(notice(null)).toContain(uk.Order.linkOpening);
    expect(notice('refused')).toContain(uk.Order.linkRefused);
    expect(notice('refused')).not.toContain('<button');
    expect(notice('unavailable')).toContain(uk.Order.linkUnavailable);
    expect(notice('unavailable')).toMatch(/<button .*Спробувати ще раз<\/button>/s);
  });
});

describe('the cart after "Купити знову" (#430 P14, #433 R8)', () => {
  const notice = (query: Record<string, string>) =>
    html(createElement(ReorderNotice, { skipped: parseSkipped(query) }));

  it('gives every reason with its own count', () => {
    const text = notice({ skipped: '2', length: '1', busy: '3' });
    expect(text).toContain('Не вдалося додати: 2.');
    expect(text).toContain('Не вдалося додати через довжину: 1.');
    expect(text).toContain('сервіс не відповів: 3.');
  });

  it('says only what was added when nothing was left out, or the address was edited', () => {
    const queries: Record<string, string>[] = [{}, { skipped: '-1', length: 'x', busy: '1.5' }];
    for (const query of queries) {
      expect(notice(query)).toContain(uk.Cart.fromReorder);
      expect(notice(query)).not.toContain('Не вдалося');
    }
  });
});
