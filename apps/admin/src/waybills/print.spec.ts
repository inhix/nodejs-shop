import type { AdminOrderSummary, ShipmentStatus, WaybillPrintFormat } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { shipment, shown } from '../orders/order-example';
import { printProblemOf } from './print-problem';
import { printWaybills } from './print-waybills';
import { PrintableTable } from './printable-table';

const { get, remember } = vi.hoisted(() => ({ get: vi.fn(), remember: vi.fn() }));
vi.mock('../api-client', () => ({ getApiClient: () => Promise.resolve({ GET: get }) }));
vi.mock('./print-format', () => ({ rememberPrintFormat: remember }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
}));

const words = messages.PrintWaybills;
const ID = (last: number) => `01937a5e-0000-7000-8000-00000000000${String(last)}`;

const render = (children: ReactNode) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'uk' as const,
      messages,
      timeZone: 'Europe/Kyiv',
      children,
    }),
  );

afterEach(() => {
  vi.clearAllMocks();
});

describe('GET /api/waybills/print', () => {
  const print = (query: string) =>
    printWaybills(new Request(`http://admin.test/api/waybills/print?${query}`));

  it("passes on the API's PDF, kept in no cache, and remembers the format", async () => {
    get.mockResolvedValue({
      data: new TextEncoder().encode('%PDF-1.4').buffer,
      response: new Response(),
    });
    const response = await print(`format=waybills&orderId=${ID(1)}&orderId=${ID(2)}`);
    expect(await response.text()).toBe('%PDF-1.4');
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(get).toHaveBeenCalledWith('/admin/shipments/print', {
      params: { query: { format: 'waybills', orderId: [ID(1), ID(2)] } },
      parseAs: 'arrayBuffer',
    });
    expect(remember).toHaveBeenCalledWith('waybills');
  });

  it.each(['waybill_not_printable', 'carrier_unavailable'])(
    'opens a page that explains %s',
    async (code) => {
      get.mockResolvedValue({
        error: {
          type: 'about:blank',
          title: 'No',
          status: 409,
          detail: 'No.',
          instance: '/',
          code,
          requestId: 'r-1',
        },
        response: new Response(null, { status: 409 }),
      });
      await expect(print(`format=labels_a4&orderId=${ID(1)}`)).rejects.toThrow(
        `redirect /waybills/not-printed?problem=${code}`,
      );
      expect(remember).not.toHaveBeenCalled();
    },
  );

  it('asks the API nothing for an address that makes no sense', async () => {
    for (const query of ['', 'format=a5&orderId=1', 'format=labels_a4']) {
      await expect(print(query)).rejects.toThrow('problem=generic');
    }
    expect(get).not.toHaveBeenCalled();
  });

  it('has words for every problem', () => {
    expect(printProblemOf('constructor')).toBe('generic');
    for (const problem of Object.keys(words.problems))
      expect(printProblemOf(problem)).toBe(problem);
  });
});

describe('choosing what to print', () => {
  const order = (last: number, status: ShipmentStatus): AdminOrderSummary => ({
    id: ID(last),
    number: 1040 + last,
    status: 'fulfilling',
    paymentMethod: 'cod',
    placedAt: '2026-12-23T22:30:00.000Z',
    total: { amount: 125_050, currency: 'UAH' },
    itemCount: 1,
    hasCustomerNote: false,
    hasStaffNote: false,
    customer: { lastName: 'Коваль', firstName: 'Олена', phone: '+380501234567' },
    city: 'Київ',
    shipment: {
      status,
      waybillNumber: status === 'created' ? `2045000000000${String(last)}` : null,
      carrierStatus: null,
    },
  });
  const table = (orders: AdminOrderSummary[], format: WaybillPrintFormat = 'labels_a4') =>
    render(createElement(PrintableTable, { orders, format }));
  const sent = (html: string) =>
    [...html.matchAll(/name="orderId" value="([^"]+)"/g)].map((match) => match[1]);

  it('starts with every parcel that has its waybill, and leaves out one still being made', () => {
    const html = table([order(1, 'created'), order(2, 'queued'), order(3, 'created')]);
    expect(sent(html)).toEqual([ID(1), ID(3)]);
    expect(html).toContain('Надрукувати: 2');
    expect(html).toContain('Друкувати для замовлення №1041');
    expect(html).not.toContain('Друкувати для замовлення №1042');
  });

  it('offers no printing while no waybill is made', () => {
    const html = table([order(2, 'queued')]);
    expect(html).not.toContain('<form');
    expect(html).toContain('№1042');
  });

  it('starts with the format printed last', () => {
    expect(table([order(1, 'created')], 'labels_100x100')).toContain(
      '<input type="hidden" name="format" value="labels_100x100"/>',
    );
  });
});

describe("printing from an order's page", () => {
  it('is there while the parcel is with the shop, and not for a cancelled order', () => {
    const offered = (status: 'fulfilling' | 'shipped' | 'cancelled', waybill: ShipmentStatus) =>
      shown({ status, shipment: shipment({ status: waybill }) }).includes('/api/waybills/print');
    expect(offered('fulfilling', 'created')).toBe(true);
    expect(offered('fulfilling', 'failed')).toBe(false);
    expect(offered('shipped', 'in_transit')).toBe(false);
    expect(offered('cancelled', 'created')).toBe(false);
  });
});
