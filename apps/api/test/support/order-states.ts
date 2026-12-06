import { PAYMENT_METHODS } from '@shop/contracts';
import type { OrderStatus, PaymentMethod } from '@shop/contracts';

import { initialStatus, TRANSITIONS } from '../../src/orders/order-state-machine.js';

/** Where an order is: its payment method and status. */
export interface OrderPosition {
  readonly paymentMethod: PaymentMethod;
  readonly status: OrderStatus;
}

/** One status change as a database update. */
export interface OrderStep extends OrderPosition {
  readonly event: string;
}

/**
 * The payment method an order has after `event`: switching to COD changes it, as the caller of
 * `transition()` must (order-state-machine.ts).
 */
function methodAfter(event: string, method: PaymentMethod): PaymentMethod {
  return event === 'switched_to_cod' ? 'cod' : method;
}

/** The steps the state machine allows from a position. */
export function stepsFrom(position: OrderPosition): OrderStep[] {
  return TRANSITIONS.filter(
    (step) =>
      step.from === position.status &&
      (step.paymentMethod === undefined || step.paymentMethod === position.paymentMethod),
  ).map((step) => ({
    paymentMethod: methodAfter(step.event, position.paymentMethod),
    status: step.to,
    event: step.event,
  }));
}

export const positionKey = (position: OrderPosition) =>
  `${position.paymentMethod}:${position.status}`;

/**
 * Every position an order can reach, each with the shortest list of steps from where it was
 * placed (breadth-first over `TRANSITIONS`).
 */
export function reachablePositions(): Map<string, { start: OrderPosition; steps: OrderStep[] }> {
  const found = new Map<string, { start: OrderPosition; steps: OrderStep[] }>();
  const queue: { start: OrderPosition; at: OrderPosition; steps: OrderStep[] }[] = [];
  for (const paymentMethod of PAYMENT_METHODS) {
    const start = { paymentMethod, status: initialStatus(paymentMethod) };
    found.set(positionKey(start), { start, steps: [] });
    queue.push({ start, at: start, steps: [] });
  }
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const step of stepsFrom(next.at)) {
      if (found.has(positionKey(step))) continue;
      const steps = [...next.steps, step];
      found.set(positionKey(step), { start: next.start, steps });
      queue.push({ start: next.start, at: step, steps });
    }
  }
  return found;
}
