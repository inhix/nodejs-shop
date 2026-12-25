import { ATTENTION_KINDS } from '@shop/contracts';
import type { AttentionItem, AttentionList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import type { OrdersView } from '../orders/list-query';
import { allDone } from './all-done';
import { AttentionResults } from './attention-results';
import { attentionHref, parseCursor } from './attention-view';

const words = messages.Attention;
const ITEM: AttentionItem = {
  id: '01937a5e-0000-7000-8000-000000000009',
  kind: 'transfer_due',
  // 00:30 on 24 December in Kyiv.
  since: '2026-12-23T22:30:00.000Z',
  amount: { amount: 125_050, currency: 'UAH' },
  order: {
    id: '01937a5e-0000-7000-8000-000000000001',
    number: 1042,
    status: 'refund_pending',
    customer: { lastName: 'Коваль', firstName: 'Олена' },
  },
};

const page = (items: AttentionItem[], nextCursor: string | null = null) =>
  ({ ok: true, data: { items, nextCursor } }) as const;
const DOWN = { ok: false, error: { status: null, code: 'unavailable' } } as const;

function results(loaded: Loaded<AttentionList>, cursor?: string): string {
  const children = createElement(AttentionResults, { cursor, loaded });
  const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props)).replaceAll(
    /[\u00a0\u202f]|&nbsp;/g,
    ' ',
  );
}

describe('AttentionResults', () => {
  it('says what is wrong, with which order, since when and for how much', () => {
    const shown = results(page([ITEM]));
    for (const text of [
      words.kinds.transfer_due.title,
      words.kinds.transfer_due.about,
      '№1042',
      `/orders/${ITEM.order.id}`,
      'Коваль Олена',
      '1 250,50 ₴',
      '24.12.2026, 00:30',
    ]) {
      expect(shown).toContain(text);
    }
  });

  it('has words for every kind, and shows no sum for a waybill', () => {
    for (const kind of ATTENTION_KINDS) {
      const shown = results(page([{ ...ITEM, kind, amount: null }]));
      expect(shown).toContain(words.kinds[kind].title);
      expect(shown).toContain(words.kinds[kind].about);
      expect(shown).not.toContain('₴');
    }
  });

  it('keeps the order the API gives', () => {
    const later = { ...ITEM, id: 'later', order: { ...ITEM.order, number: 7 } };
    const shown = results(page([ITEM, later]));
    expect(shown.indexOf('№1042')).toBeLessThan(shown.indexOf('№7'));
  });

  it('says so when nothing waits, when the last page emptied, and when the API is down', () => {
    expect(results(page([]))).toContain(words.empty);
    expect(results(page([]), 'abc')).toContain(words.noMore);
    expect(results(page([]), 'abc')).not.toContain(words.empty);
    expect(results(DOWN)).toContain(words.unavailable);
    expect(results(DOWN)).not.toContain(words.empty);
  });

  it('pages forward and back to the start', () => {
    const shown = results(page([ITEM], 'def'), 'abc');
    expect(shown).toContain('href="/attention?cursor=def"');
    expect(shown).toContain('href="/attention"');
    expect(parseCursor({ cursor: 'a_1-B' })).toBe('a_1-B');
    expect(parseCursor({ cursor: '<b>' })).toBeUndefined();
    expect(attentionHref(undefined)).toBe('/attention');
  });
});

describe('allDone', () => {
  const action: OrdersView = { view: 'action' };
  const orders = (count: number) => page(Array<never>(count)) as never;

  it('is true only when neither list has anything', async () => {
    expect(await allDone(action, orders(0), () => Promise.resolve(page([])))).toBe(true);
    expect(await allDone(action, orders(0), () => Promise.resolve(page([ITEM])))).toBe(false);
    // Not known is not done.
    expect(await allDone(action, orders(0), () => Promise.resolve(DOWN))).toBe(false);
  });

  it('asks only when the whole list of orders to act on is empty', async () => {
    const ask = vi.fn(() => Promise.resolve(page([])));
    for (const view of [
      { view: 'all' },
      { ...action, status: 'paid' },
      { ...action, cursor: 'abc' },
    ] as const) {
      expect(await allDone(view, orders(0), ask)).toBe(false);
    }
    expect(await allDone(action, orders(1), ask)).toBe(false);
    expect(await allDone(action, DOWN, ask)).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
});
