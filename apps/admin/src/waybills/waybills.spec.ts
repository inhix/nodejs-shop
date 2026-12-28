import { WAYBILL_FILTERS } from '@shop/contracts';
import type { AdminOrderList, AdminOrderSummary } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { WaybillResults } from './waybill-results';
import { parseWaybillsView, waybillsHref } from './waybills-view';
import type { WaybillsView } from './waybills-view';

vi.mock('./bulk-actions', () => ({ createWaybills: () => Promise.resolve({}) }));

const ORDER: AdminOrderSummary = {
  id: '01937a5e-0000-7000-8000-000000000001',
  number: 1042,
  status: 'fulfilling',
  paymentMethod: 'cod',
  placedAt: '2026-12-23T22:30:00.000Z',
  total: { amount: 125_050, currency: 'UAH' },
  itemCount: 3,
  hasCustomerNote: false,
  hasStaffNote: false,
  customer: { lastName: 'Коваль', firstName: 'Олена', phone: '+380501234567' },
  city: 'Київ',
  shipment: null,
};

function results(view: WaybillsView, loaded: Loaded<AdminOrderList>): string {
  const children = createElement(WaybillResults, { view, loaded, printFormat: 'labels_a4' });
  const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props)).replaceAll(
    /[\u00a0\u202f]|&nbsp;/g,
    ' ',
  );
}

const page = (items: AdminOrderSummary[], nextCursor: string | null = null) =>
  ({ ok: true, data: { items, nextCursor } }) as const;
const words = messages.Waybills;

describe('the waybills page address', () => {
  it('opens on the orders without a waybill, and each list has its own address', () => {
    expect(parseWaybillsView({})).toEqual({ view: 'none' });
    expect(waybillsHref({ view: 'none' })).toBe('/waybills');
    for (const view of WAYBILL_FILTERS) {
      const { searchParams } = new URL(waybillsHref({ view, cursor: 'abc_1' }), 'http://admin');
      expect(parseWaybillsView(Object.fromEntries(searchParams))).toEqual({
        view,
        cursor: 'abc_1',
      });
    }
  });

  it('leaves out what makes no sense', () => {
    expect(parseWaybillsView({ view: 'printed', cursor: '<b>' })).toEqual({ view: 'none' });
    expect(parseWaybillsView({ view: ['ready', 'none'] })).toEqual({ view: 'none' });
  });
});

describe('WaybillResults', () => {
  it('shows the order, where it goes and what it costs', () => {
    const shown = results({ view: 'none' }, page([ORDER]));
    for (const text of [
      '№1042',
      `/orders/${ORDER.id}`,
      'Коваль Олена',
      'tel:+380501234567',
      'Київ',
      '1 250,50 ₴',
      'При отриманні',
    ]) {
      expect(shown).toContain(text);
    }
  });

  it("shows the waybill's number, state and Nova Poshta's words", () => {
    const shipment = {
      status: 'arrived' as const,
      waybillNumber: '20450000000001',
      carrierStatus: 'Прибув на відділення',
    };
    const shown = results({ view: 'moving' }, page([{ ...ORDER, status: 'shipped', shipment }]));
    expect(shown).toContain('№ 20450000000001');
    expect(shown).toContain(messages.OrderWaybill.status.arrived);
    expect(shown).toContain('Прибув на відділення');
  });

  it('does not show a deleted waybill as one', () => {
    const shipment = {
      status: 'cancelled' as const,
      waybillNumber: '20450000000001',
      carrierStatus: null,
    };
    const shown = results({ view: 'ready' }, page([{ ...ORDER, shipment }]));
    expect(shown).toContain(words.noWaybill);
    expect(shown).not.toContain('20450000000001');
  });

  it('asks for parcels only where a waybill is missing', () => {
    const submit = messages.BulkWaybills.submit;
    expect(results({ view: 'none' }, page([ORDER]))).toContain(submit);
    expect(results({ view: 'none' }, page([]))).not.toContain(submit);
    expect(results({ view: 'ready' }, page([ORDER]))).not.toContain(submit);
  });

  it('says what an empty list means, for each list', () => {
    for (const view of WAYBILL_FILTERS) {
      expect(results({ view }, page([]))).toContain(words.empty[view]);
    }
    expect(results({ view: 'none', cursor: 'abc' }, page([]))).toContain(words.noMore);
  });

  it('pages within the list, and says when the API did not answer', () => {
    const shown = results({ view: 'ready', cursor: 'abc' }, page([ORDER], 'def'));
    expect(shown).toContain('href="/waybills?view=ready"');
    expect(shown).toContain('href="/waybills?view=ready&amp;cursor=def"');
    const down = { ok: false, error: { status: null, code: 'unavailable' } } as const;
    expect(results({ view: 'none' }, down)).toContain(words.unavailable);
  });
});
