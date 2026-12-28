import { adminOrderSchema } from '@shop/contracts';
import type { AdminOrder } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import messages from '../../messages/uk.json';
import { OrderDetails } from './order-details';

/** The example order the order page's specs start from. */
export const uah = (amount: number) => ({ amount, currency: 'UAH' });
const VARIANT = '01937a5e-0000-7000-8000-000000000002';

type Step = AdminOrder['timeline'][number];
export const step = (over: Partial<Step>): Step => ({
  status: 'confirmed',
  at: '2026-12-23T22:30:00.000Z',
  event: 'order_placed',
  actorType: 'customer',
  actorId: null,
  actorName: null,
  note: null,
  ...over,
});

export const ITEM: AdminOrder['items'][number] = {
  kind: 'product',
  variantId: VARIANT,
  name: 'Льон',
  sku: 'LEN-1',
  attributes: { color: 'синій' },
  measure: 'length',
  unitPrice: uah(5_000),
  pricePerMetre: uah(50_000),
  quantity: 13,
  lineTotal: uah(65_000),
};

// Parsed, so the example stays an order the API could send.
export const ORDER = adminOrderSchema.parse({
  id: '01937a5e-0000-7000-8000-000000000001',
  number: 1042,
  status: 'confirmed',
  paymentMethod: 'cod',
  placedAt: '2026-12-23T22:30:00.000Z',
  paymentDueAt: null,
  items: [ITEM],
  subtotal: uah(65_000),
  discount: uah(0),
  shipping: uah(0),
  total: uah(65_000),
  delivery: {
    carrier: 'nova_poshta',
    kind: 'branch',
    number: '1',
    name: 'Відділення №1: вул. Тестова, 1',
    shortAddress: 'Тестоград, Тестова, 1',
    city: 'Тестоград',
    region: 'Київська',
  },
  customerNote: null,
  payment: { state: 'cash_on_delivery' },
  locale: 'uk',
  customer: {
    lastName: 'Коваль',
    firstName: 'Олена',
    paternalName: null,
    email: 'olena@example.com',
    phone: '+380501234567',
    userId: null,
  },
  staffNotes: [],
  payments: [],
  refunds: [],
  discountCode: null,
  codBlocked: false,
  codBlocks: [],
  receipts: [],
  shipment: null,
  allowedActions: [],
  timeline: [step({})],
} satisfies AdminOrder);

/** The fields one of the page's forms really sends, not ones made up in a test. */
export function hiddenFields(page: string): Record<string, string> {
  return Object.fromEntries(
    [...page.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]),
  ) as Record<string, string>;
}

/** The staff member who looks at the example order. */
export const STAFF = '01937a5e-0000-7000-8000-00000000000b';

/** The page's HTML for an order that differs from the example, with plain spaces. */
export function shown(over: Partial<AdminOrder> = {}, backTo = '/orders'): string {
  const children = createElement(OrderDetails, {
    order: { ...ORDER, ...over },
    backTo,
    printFormat: 'labels_a4',
    staffId: STAFF,
  });
  const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props)).replaceAll(
    /[\u00a0\u202f]|&nbsp;/g,
    ' ',
  );
}

const AT = '2026-12-23T22:40:00.000Z';
const PAYMENT = '01937a5e-0000-7000-8000-000000000003';

type Of<K extends 'payments' | 'refunds' | 'receipts'> = AdminOrder[K][number];
type Shipment = NonNullable<AdminOrder['shipment']>;

/** A paid card payment, or what `over` makes of it. */
export const payment = (over: Partial<Of<'payments'>> = {}): Of<'payments'> => ({
  id: PAYMENT,
  method: 'card',
  provider: 'monobank',
  status: 'succeeded',
  amount: uah(65_000),
  providerRef: 'inv-1',
  excessReason: null,
  failureReason: null,
  createdAt: AT,
  settledAt: AT,
  ...over,
});

/** That payment's refund, done. */
export const refund = (over: Partial<Of<'refunds'>> = {}): Of<'refunds'> => ({
  id: `refund-${over.status ?? 'succeeded'}`,
  paymentId: PAYMENT,
  reason: 'order',
  method: 'provider',
  status: 'succeeded',
  amount: uah(65_000),
  failureReason: null,
  recordable: false,
  reference: null,
  recordedBy: null,
  recordedByName: null,
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

/** That payment's receipt, issued. */
export const receipt = (over: Partial<Of<'receipts'>> = {}): Of<'receipts'> => ({
  id: '01937a5e-0000-7000-8000-000000000005',
  kind: 'sale',
  status: 'issued',
  amount: uah(65_000),
  paymentId: PAYMENT,
  refundId: null,
  fiscalCode: 'FC-123',
  taxUrl: null,
  issuedAt: AT,
  failureReason: null,
  recordable: false,
  recordedAt: null,
  recordedBy: null,
  recordedByName: null,
  createdAt: AT,
  ...over,
});

/** A waybill just created. */
export const shipment = (over: Partial<Shipment> = {}): Shipment => ({
  id: '01937a5e-0000-7000-8000-000000000006',
  carrier: 'nova_poshta',
  status: 'created',
  waybillNumber: '20600000000001',
  deliveryCost: null,
  estimatedDeliveryDate: null,
  weightKg: 1,
  lengthCm: 30,
  widthCm: 20,
  heightCm: 10,
  errorCodes: [],
  returnWaybillNumber: null,
  carrierStatus: null,
  lastTrackedAt: null,
  createdAt: AT,
  ...over,
});
