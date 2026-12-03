import { ORDER_STATUSES, PAYMENT_METHODS } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { CARD_ONLY_STATUSES, COD_ONLY_STATUSES } from '../../src/orders/order-state-machine.js';
import { reachablePositions } from '../support/order-states.js';

describe('statuses by payment method', () => {
  const reachable = [...reachablePositions().keys()];
  const statusesOf = (method: string) =>
    ORDER_STATUSES.filter((status) => reachable.includes(`${method}:${status}`));

  it('reaches every status with some payment method', () => {
    for (const status of ORDER_STATUSES) {
      expect(
        PAYMENT_METHODS.some((method) => statusesOf(method).includes(status)),
        status,
      ).toBe(true);
    }
  });

  // The database checks are built from these lists (#113, D3).
  it('lists exactly the statuses only card orders reach', () => {
    expect([...CARD_ONLY_STATUSES].sort()).toEqual(
      statusesOf('card')
        .filter((status) => !statusesOf('cod').includes(status))
        .sort(),
    );
  });

  it('lists exactly the statuses only COD orders reach', () => {
    expect([...COD_ONLY_STATUSES].sort()).toEqual(
      statusesOf('cod')
        .filter((status) => !statusesOf('card').includes(status))
        .sort(),
    );
  });
});
