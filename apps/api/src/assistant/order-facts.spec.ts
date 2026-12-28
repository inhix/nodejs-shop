import type { AdminOrder } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { orderFacts } from './order-facts.js';

const AT = '2026-12-23T22:40:00.000Z';
const uah = (amount: number) => ({ amount, currency: 'UAH' as const });

const ORDER: AdminOrder = {
  id: '01937a5e-0000-7000-8000-000000000001',
  number: 1042,
  status: 'confirmed',
  paymentMethod: 'cod',
  placedAt: AT,
  paymentDueAt: null,
  items: [],
  subtotal: uah(65_000),
  discount: uah(0),
  shipping: uah(0),
  total: uah(65_000),
  delivery: null,
  customerNote: 'Подзвоніть Олені на +380501234567',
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
  staffNotes: [
    {
      id: '01937a5e-0000-7000-8000-000000000008',
      text: 'Дзвонили Олені на +380501234567, не відповідає',
      authorId: '01937a5e-0000-7000-8000-000000000009',
      authorName: 'Тестова Марія',
      createdAt: AT,
      deletedAt: null,
    },
  ],
  payments: [],
  refunds: [],
  discountCode: null,
  codBlocked: false,
  codBlocks: [],
  receipts: [],
  shipment: null,
  allowedActions: [],
  timeline: [],
};

const PAYMENT: AdminOrder['payments'][number] = {
  id: '01937a5e-0000-7000-8000-000000000003',
  method: 'cod',
  provider: 'nova_poshta',
  status: 'created',
  amount: uah(65_000),
  providerRef: null,
  excessReason: null,
  failureReason: null,
  createdAt: AT,
  settledAt: null,
};
const REFUND: AdminOrder['refunds'][number] = {
  id: '01937a5e-0000-7000-8000-000000000004',
  paymentId: PAYMENT.id,
  reason: 'order',
  method: 'bank_transfer',
  status: 'pending',
  amount: uah(65_000),
  failureReason: null,
  recordable: true,
  reference: null,
  recordedBy: null,
  recordedByName: null,
  createdAt: AT,
  updatedAt: AT,
};
const SHIPMENT: NonNullable<AdminOrder['shipment']> = {
  id: '01937a5e-0000-7000-8000-000000000006',
  carrier: 'nova_poshta',
  status: 'needs_check',
  waybillNumber: null,
} as NonNullable<AdminOrder['shipment']>;

const facts = (over: Partial<AdminOrder>) => orderFacts({ ...ORDER, ...over }, 'uk');

describe('what the helper knows about an order', () => {
  it('names statuses as the Russian admin does (#729)', () => {
    const russian = orderFacts({ ...ORDER, status: 'cancelled' }, 'ru');
    expect(russian).toContain('«Отменён»');
    expect(russian).not.toContain('«Скасовано»');
  });

  it('does not hold what the customer or staff wrote (#705)', () => {
    expect(ORDER.customerNote).not.toBeNull();
    expect(ORDER.staffNotes).toHaveLength(1);
    expect(facts({})).not.toMatch(/Подзвоніть|Дзвонили|Марія|380/);
  });

  it('says cash on delivery waits for the parcel, not that a payment has begun', () => {
    expect(facts({ payments: [PAYMENT] })).toContain('оплата при отриманні посилки');
    const returned = facts({ status: 'returned', payments: [PAYMENT] });
    expect(returned).toContain('при отриманні, не оплачено');
    expect(facts({ payments: [{ ...PAYMENT, method: 'card' }] })).toContain('розпочато');
  });

  it('says when a refund waits for the shop itself', () => {
    expect(facts({ refunds: [REFUND] })).toContain('чекає на переказ від нас');
    expect(facts({ refunds: [{ ...REFUND, method: 'provider' }] })).toContain('готується');
  });

  it('names buttons as the page does', () => {
    expect(facts({})).toMatch(/Кнопки, .*: жодної$/);
    const record = { allowedActions: ['record_refund' as const] };
    expect(facts({ ...record, refunds: [REFUND] })).toContain('«Записати переказ»');
    expect(facts({ ...record, refunds: [{ ...REFUND, method: 'provider' }] })).toContain(
      '«Підтвердити повернення»',
    );
    const remove = { allowedActions: ['delete_shipment' as const] };
    expect(facts({ ...remove, shipment: SHIPMENT })).toContain('«Накладну перевірено»');
    expect(facts({ ...remove, shipment: { ...SHIPMENT, status: 'lost' } })).toContain(
      '«Прибрати втрачену накладну»',
    );
    expect(facts({ ...remove, shipment: { ...SHIPMENT, status: 'created' } })).toContain(
      '«Видалити накладну»',
    );
  });
});
