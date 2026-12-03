import { ORDER_STATUSES, PAYMENT_METHODS, TERMINAL_ORDER_STATUSES } from '@shop/contracts';
import type { OrderStatus, PaymentMethod } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import {
  initialStatus,
  ORDER_EVENT_TYPES,
  transition,
  TRANSITIONS,
} from './order-state-machine.js';
import type { Actor, OrderEvent, OrderEventType, OrderState } from './order-state-machine.js';

const ACTORS: readonly Actor[] = ['customer', 'staff', 'system'];
const TOTAL = 125_000;

function order(status: OrderStatus, paymentMethod: PaymentMethod = 'card'): OrderState {
  return { status, paymentMethod, totalAmount: TOTAL, currency: 'UAH' };
}

/** An event; a payment pays the order's total unless told otherwise. */
function event(type: OrderEventType, actor: Actor = 'system'): OrderEvent {
  return type === 'payment_succeeded'
    ? { type, actor, amount: TOTAL, currency: 'UAH' }
    : { type, actor };
}

describe('initialStatus', () => {
  it('starts card orders waiting for payment and COD orders confirmed', () => {
    expect(initialStatus('card')).toBe('pending_payment');
    expect(initialStatus('cod')).toBe('confirmed');
  });
});

describe('transition: every combination', () => {
  const combinations = ORDER_STATUSES.flatMap((status) =>
    ORDER_EVENT_TYPES.flatMap((type) =>
      PAYMENT_METHODS.flatMap((method) => ACTORS.map((actor) => ({ status, type, method, actor }))),
    ),
  );

  it.each(combinations)('$status + $type ($method, $actor)', ({ status, type, method, actor }) => {
    const result = transition(order(status, method), event(type, actor));
    const rules = TRANSITIONS.filter((rule) => rule.from === status && rule.event === type);
    const rule = rules.find((r) => r.paymentMethod === undefined || r.paymentMethod === method);

    if (rules.length === 0) {
      expect(result).toEqual({ ok: false, error: { kind: 'not_allowed', status, event: type } });
    } else if (rule === undefined) {
      // The event exists for the other payment method only, and the refusal says which (#113).
      const only = rules.find((r) => r.paymentMethod !== undefined)?.paymentMethod;
      expect(result).toEqual({
        ok: false,
        error: { kind: 'guard_failed', status, event: type, reason: `${String(only)}_only` },
      });
    } else if (!rule.actors.includes(actor)) {
      expect(result).toEqual({
        ok: false,
        error: { kind: 'forbidden_actor', status, event: type, actor },
      });
    } else {
      expect(result).toEqual({ ok: true, from: status, to: rule.to });
    }
  });

  it('treats as terminal exactly the statuses with no way out', () => {
    // Both ways: a terminal status accepts nothing, and a status that accepts nothing is listed
    // as terminal (#113, D8).
    const withWayOut = new Set(TRANSITIONS.map((rule) => rule.from));
    expect([...TERMINAL_ORDER_STATUSES].sort()).toEqual(
      ORDER_STATUSES.filter((status) => !withWayOut.has(status)).sort(),
    );
  });

  // That every status is reachable from where orders start: test/orders/order-states.spec.ts.
  it('uses exactly the statuses in the contracts list', () => {
    const used = new Set(TRANSITIONS.flatMap((rule) => [rule.from, rule.to]));
    expect([...used].sort()).toEqual([...ORDER_STATUSES].sort());
  });
});

describe('transition: ADR 0011 rules', () => {
  it('takes a card order through the main flow to completed', () => {
    const path: [OrderStatus, OrderEventType, Actor][] = [
      ['pending_payment', 'payment_succeeded', 'system'],
      ['paid', 'fulfilment_started', 'staff'],
      ['fulfilling', 'parcel_accepted', 'system'],
      ['shipped', 'parcel_delivered', 'system'],
      ['delivered', 'return_period_ended', 'system'],
    ];
    let status: OrderStatus = initialStatus('card');
    for (const [expectedFrom, type, actor] of path) {
      expect(status).toBe(expectedFrom);
      const result = transition(order(status), event(type, actor));
      if (!result.ok) throw new Error(`Rejected ${type} in ${status}`);
      status = result.to;
    }
    expect(status).toBe('completed');
  });

  it('rejects a payment that arrives after the order was cancelled', () => {
    expect(transition(order('cancelled'), event('payment_succeeded'))).toEqual({
      ok: false,
      error: { kind: 'not_allowed', status: 'cancelled', event: 'payment_succeeded' },
    });
  });

  it('rejects a payment for a different amount or currency', () => {
    for (const paid of [
      { amount: TOTAL - 1, currency: 'UAH' },
      { amount: TOTAL, currency: 'EUR' },
    ]) {
      expect(
        transition(order('pending_payment'), {
          type: 'payment_succeeded',
          actor: 'system',
          ...paid,
        }),
      ).toMatchObject({ ok: false, error: { kind: 'guard_failed', reason: 'amount_mismatch' } });
    }
  });

  it('lets a customer whose payment failed switch to COD', () => {
    expect(transition(order('pending_payment'), event('switched_to_cod', 'customer'))).toEqual({
      ok: true,
      from: 'pending_payment',
      to: 'confirmed',
    });
  });

  it('blocks fulfilment and shipping while a refund is pending', () => {
    for (const type of ORDER_EVENT_TYPES.filter((t) => t !== 'refund_completed')) {
      expect(transition(order('refund_pending'), event(type, 'staff')).ok).toBe(false);
    }
    expect(transition(order('refund_pending'), event('refund_completed'))).toMatchObject({
      ok: true,
      to: 'refunded',
    });
  });

  it('returns an uncollected COD parcel, but refunds an uncollected card parcel', () => {
    expect(transition(order('shipped', 'cod'), event('parcel_returned'))).toMatchObject({
      ok: true,
      to: 'returned',
    });
    expect(transition(order('shipped', 'card'), event('parcel_returned'))).toMatchObject({
      ok: true,
      to: 'refund_pending',
    });
  });

  it('cancels a paid order through a refund, not straight to cancelled', () => {
    expect(transition(order('paid'), event('cancel_requested', 'customer'))).toMatchObject({
      ok: true,
      to: 'refund_pending',
    });
  });

  it('lets only staff cancel an order that is being packed', () => {
    for (const method of PAYMENT_METHODS) {
      expect(
        transition(order('fulfilling', method), event('cancel_requested', 'customer')),
      ).toMatchObject({ ok: false, error: { kind: 'forbidden_actor', actor: 'customer' } });
    }
    expect(
      transition(order('fulfilling', 'cod'), event('cancel_requested', 'staff')),
    ).toMatchObject({ ok: true, to: 'cancelled' });
    expect(
      transition(order('fulfilling', 'card'), event('cancel_requested', 'staff')),
    ).toMatchObject({ ok: true, to: 'refund_pending' });
  });

  it('never lets a customer confirm their own payment, delivery or refund', () => {
    for (const [status, type] of [
      ['pending_payment', 'payment_succeeded'],
      ['shipped', 'parcel_delivered'],
      ['refund_pending', 'refund_completed'],
    ] as const) {
      expect(transition(order(status), event(type, 'customer'))).toMatchObject({
        ok: false,
        error: { kind: 'forbidden_actor' },
      });
    }
  });

  it('does not reopen a completed order for a return', () => {
    expect(transition(order('completed'), event('return_received', 'staff'))).toMatchObject({
      ok: false,
      error: { kind: 'not_allowed' },
    });
  });
});
