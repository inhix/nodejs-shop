import type { AdminOrder, OrderStatus, ShipmentStatus } from '@shop/contracts';
import { ORDER_STATUSES, SHIPMENT_STATUSES, WAYBILL_DELAYED_MINUTES } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { ORDER, payment, receipt, refund, shipment, shown } from './order-example';
import { ORDER_PROBLEMS, orderProblems } from './order-problems';

const problems = (over: Partial<AdminOrder>) => orderProblems({ ...ORDER, ...over });
const parcel = (status: OrderStatus, at: ShipmentStatus, minutesOld = 0) => {
  const createdAt = new Date(Date.now() - minutesOld * 60_000).toISOString();
  return problems({ status, shipment: shipment({ status: at, createdAt }) });
};

describe('orderProblems', () => {
  it('finds nothing wrong with a normal order, whatever its status', () => {
    for (const status of ORDER_STATUSES) {
      // A cancelled order has had its waybill deleted.
      const at = ['cancelled', 'refund_pending', 'refunded'].includes(status)
        ? 'cancelled'
        : 'created';
      expect(
        problems({
          status,
          payments: [payment()],
          receipts: [receipt()],
          shipment: shipment({ status: at }),
        }),
      ).toEqual([]);
    }
  });

  it('does not call a declined or replaced payment a problem: the customer tries again', () => {
    expect(problems({ payments: [payment({ status: 'failed', failureReason: '59' })] })).toEqual(
      [],
    );
  });

  it('reports a refused refund until a later one of the same payment is on its way', () => {
    const failed = refund({ status: 'failed' });
    expect(problems({ status: 'refund_pending', refunds: [failed] })).toEqual(['refund_failed']);
    for (const status of ['pending', 'processing', 'succeeded'] as const) {
      expect(problems({ refunds: [failed, refund({ status })] })).toEqual([]);
    }
    // Another payment's refund does not help this one.
    expect(problems({ refunds: [failed, refund({ paymentId: 'other' })] })).toEqual([
      'refund_failed',
    ]);
  });

  it('reports an excess payment until its money is back', () => {
    const payments = [payment(), payment({ id: 'extra', excessReason: 'duplicate' })];
    const back = (status: 'pending' | 'succeeded' | 'failed') =>
      problems({ payments, refunds: [refund({ paymentId: 'extra', reason: 'excess', status })] });
    expect(problems({ payments })).toEqual(['excess_payment']);
    expect(back('pending')).toEqual(['excess_payment']);
    expect(back('succeeded')).toEqual([]);
    // Said once: the refund is what needs doing.
    expect(back('failed')).toEqual(['refund_failed']);
  });

  it('warns that the money is already back only while the goods could still be sent', () => {
    const manual = { payments: [payment()], refunds: [refund({ reason: 'manual' })] };
    const warned = ORDER_STATUSES.filter((status) => problems({ status, ...manual }).length > 0);
    expect(warned).toEqual(['confirmed', 'paid', 'fulfilling']);
    // Someone gave an excess payment back by hand: the order itself is still paid.
    expect(
      problems({
        status: 'paid',
        payments: [payment({ id: 'counted' }), payment({ excessReason: 'duplicate' })],
        refunds: [refund({ reason: 'manual' })],
      }),
    ).toEqual([]);
  });

  it('reports a waybill staff must act on, and no other', () => {
    const reported = SHIPMENT_STATUSES.filter((at) => parcel('fulfilling', at).length > 0);
    expect(reported).toEqual(['needs_check', 'failed', 'lost']);
    expect(parcel('shipped', 'lost')).toEqual(['waybill_lost']);
    expect(parcel('cancelled', 'lost')).toEqual([]);
    expect(parcel('refund_pending', 'lost')).toEqual([]);
    expect(parcel('cancelled', 'failed')).toEqual([]);
    // A waybill may exist at Nova Poshta even though the order is cancelled.
    expect(parcel('cancelled', 'needs_check')).toEqual(['waybill_needs_check']);
  });

  it('reports a waybill Nova Poshta has not made for a while (#477 V24)', () => {
    for (const at of ['queued', 'creating'] as const) {
      expect(parcel('fulfilling', at, WAYBILL_DELAYED_MINUTES - 1)).toEqual([]);
      expect(parcel('fulfilling', at, WAYBILL_DELAYED_MINUTES + 1)).toEqual(['waybill_delayed']);
    }
    expect(parcel('fulfilling', 'created', 5000)).toEqual([]);
    // The next try drops it: the order is not being packed any more.
    expect(parcel('cancelled', 'queued', 5000)).toEqual([]);
  });

  it('reports the waybill a cancelled order still has, as the list does (#477 V24)', () => {
    for (const status of ['cancelled', 'refund_pending', 'refunded'] as const) {
      const reported = SHIPMENT_STATUSES.filter((at) =>
        parcel(status, at).includes('waybill_of_cancelled'),
      );
      expect(reported).toEqual(['created', 'in_transit', 'arrived']);
    }
    expect(parcel('returned', 'created')).toEqual([]);
  });

  it('reports a parcel staff may close because nobody tracks it, and names a lost one once', () => {
    const sent = (at: ShipmentStatus) =>
      problems({
        status: 'shipped',
        shipment: shipment({ status: at }),
        allowedActions: ['close_parcel'],
      });
    expect(sent('returning')).toEqual(['parcel_untracked']);
    expect(sent('lost')).toEqual(['waybill_lost']);
    expect(parcel('shipped', 'returning')).toEqual([]);
  });

  it('reports a missing receipt and a cash-on-delivery block', () => {
    expect(problems({ receipts: [receipt({ status: 'pending' })] })).toEqual([]);
    expect(problems({ receipts: [receipt({ status: 'failed' })], codBlocked: true })).toEqual([
      'receipt_failed',
      'cod_blocked',
    ]);
  });

  it('wants no receipt for a parcel nobody collected (#433 R3)', () => {
    const failed = (status: OrderStatus, recordable: boolean) =>
      problems({ status, receipts: [receipt({ status: 'failed', recordable })] });
    for (const status of ['cancelled', 'returned'] as const) {
      expect(failed(status, false)).toEqual([]);
    }
    expect(failed('shipped', false)).toEqual(['receipt_failed']);
    expect(failed('completed', true)).toEqual(['receipt_failed']);
    // An excess payment of a cancelled order.
    expect(failed('cancelled', true)).toEqual(['receipt_failed']);
  });
});

describe('the problems on the page', () => {
  it('has a title and advice for each', () => {
    for (const problem of ORDER_PROBLEMS) {
      expect(messages.OrderProblems[problem].title).not.toBe('');
      expect(messages.OrderProblems[problem].advice).not.toBe('');
    }
  });

  it('asks to record a missing receipt only once it can be (#433 R3)', () => {
    const { byHand, notDue } = messages.OrderProblems.receipt_failed.advice;
    const failed = (recordable: boolean) =>
      shown({ receipts: [receipt({ status: 'failed', recordable })] });
    expect(failed(true)).toContain(byHand);
    expect(failed(false)).toContain(notDue);
  });

  it('shows them above the items, and no empty box when all is well', () => {
    const page = shown({ codBlocked: true });
    expect(page.indexOf(messages.OrderProblems.cod_blocked.title)).toBeGreaterThan(0);
    expect(page.indexOf(messages.OrderProblems.cod_blocked.title)).toBeLessThan(
      page.indexOf('id="order-items"'),
    );
    expect(shown()).not.toContain(messages.OrderProblems.title);
  });
});
