import type { Order } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { orderErrorKey, orderPageActions, orderTime, paymentLine } from './order-page-rules';

type Shape = Parameters<typeof orderPageActions>[0];

const branch: NonNullable<Order['delivery']> = {
  carrier: 'nova_poshta',
  kind: 'branch',
  number: '1',
  name: 'Відділення №1',
  shortAddress: 'Тестова, 1',
  city: 'Київ',
  region: 'Київська',
};

function order(overrides: Partial<Shape> = {}): Shape {
  return {
    status: 'pending_payment',
    paymentMethod: 'card',
    payment: { state: 'not_started' },
    delivery: branch,
    items: [{ kind: 'product' }],
    ...overrides,
  };
}

describe('orderPageActions', () => {
  it('offers paying, paying on delivery and cancelling for a card order waiting for payment', () => {
    expect(orderPageActions(order())).toEqual({
      pay: true,
      switchToCod: true,
      cancel: true,
      buyAgain: false,
      waitForBank: false,
    });
  });

  it('offers no pay on delivery to a locker, nor for an order from before delivery snapshots', () => {
    expect(orderPageActions(order({ delivery: { ...branch, kind: 'locker' } })).switchToCod).toBe(
      false,
    );
    expect(orderPageActions(order({ delivery: null })).switchToCod).toBe(false);
  });

  it('offers no pay on delivery for samples alone, but does beside a product (ADR 0034)', () => {
    const sample = { kind: 'sample' } as const;
    expect(orderPageActions(order({ items: [sample] }))).toMatchObject({
      pay: true,
      switchToCod: false,
    });
    expect(orderPageActions(order({ items: [sample, { kind: 'product' }] })).switchToCod).toBe(
      true,
    );
  });

  it('waits after coming back from the bank, unless it declined', () => {
    expect(orderPageActions(order(), true).waitForBank).toBe(true);
    expect(orderPageActions(order(), false).waitForBank).toBe(false);
    expect(orderPageActions(order({ payment: { state: 'declined' } }), true).waitForBank).toBe(
      false,
    );
    expect(
      orderPageActions(order({ status: 'paid', payment: { state: 'paid' } }), true).waitForBank,
    ).toBe(false);
  });

  it('waits while the bank says it is processing the payment', () => {
    expect(orderPageActions(order({ payment: { state: 'in_progress' } })).waitForBank).toBe(true);
    expect(orderPageActions(order({ payment: { state: 'declined' } })).waitForBank).toBe(false);
    expect(
      orderPageActions(order({ status: 'paid', payment: { state: 'in_progress' } })).waitForBank,
    ).toBe(false);
  });

  it('lets a confirmed cash-on-delivery order be cancelled, and nothing else', () => {
    expect(
      orderPageActions(
        order({
          status: 'confirmed',
          paymentMethod: 'cod',
          payment: { state: 'cash_on_delivery' },
        }),
      ),
    ).toEqual({
      pay: false,
      switchToCod: false,
      cancel: true,
      buyAgain: false,
      waitForBank: false,
    });
  });

  it.each(['paid', 'fulfilling', 'shipped', 'delivered', 'refund_pending'] as const)(
    'offers nothing for a %s order',
    (status) => {
      expect(Object.values(orderPageActions(order({ status })))).not.toContain(true);
    },
  );

  it.each(['cancelled', 'completed', 'refunded', 'returned'] as const)(
    'offers buying a %s order again',
    (status) => {
      expect(orderPageActions(order({ status }))).toMatchObject({ buyAgain: true, cancel: false });
    },
  );
});

describe('paymentLine', () => {
  const line = (
    status: Order['status'],
    state: Order['payment']['state'],
  ): Order['payment']['state'] | null => paymentLine({ status, payment: { state } });

  it('says nothing about paying for a cancelled order, unless money was taken (#430 P8)', () => {
    expect(line('cancelled', 'not_started')).toBeNull();
    expect(line('cancelled', 'cash_on_delivery')).toBeNull();
    expect(line('cancelled', 'refund_pending')).toBe('refund_pending');
    expect(line('cancelled', 'refunded')).toBe('refunded');
  });

  it('says how the payment stands for any other order', () => {
    expect(line('pending_payment', 'not_started')).toBe('not_started');
    expect(line('confirmed', 'cash_on_delivery')).toBe('cash_on_delivery');
    expect(line('refund_pending', 'paid')).toBe('paid');
  });
});

describe('orderTime', () => {
  it('writes the moment in Kyiv time', () => {
    // 12:05 UTC is 14:05 in Kyiv in winter.
    expect(orderTime('2026-12-22T12:05:00.000Z', 'uk')).toBe('22.12.2026, 14:05');
    expect(orderTime('2026-07-01T21:30:00.000Z', 'en')).toBe('02/07/2026, 00:30');
    expect(orderTime('2026-07-01T21:30:00.000Z', 'ru')).toBe('02.07.2026, 00:30');
  });
});

describe('orderErrorKey', () => {
  it('maps the API refusals and falls back to a general message', () => {
    expect(orderErrorKey('cod_limit')).toBe('codLimit');
    expect(orderErrorKey('cod_unavailable')).toBe('codUnavailable');
    expect(orderErrorKey('payment_in_progress')).toBe('paymentInProgress');
    expect(orderErrorKey('order_not_cancellable')).toBe('notCancellable');
    expect(orderErrorKey('invalid_quantity')).toBe('lengthChanged');
    expect(orderErrorKey('cod_not_available_at_locker')).toBe('codAtLocker');
    expect(orderErrorKey('something_new')).toBe('generic');
  });
});
