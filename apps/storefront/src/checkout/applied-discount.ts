import type { DiscountCheck, Money } from '@shop/contracts';

import type { DiscountState } from './discount-actions';
import { checkoutError } from './checkout-errors';

export interface AppliedDiscount {
  readonly code: string;
  /** What the customer pays: the API's total with the discount. */
  readonly total: Money;
}

/**
 * The discount on the order now (#330), derived from the latest results instead of copied into
 * state: the last check that applied, unless the customer removed it since, or placing the order
 * since refused the code (then it is dropped and the refusal shown at the field). A
 * `price_changed` since keeps the code at the total the API gave (#245).
 */
export function appliedDiscount(
  check: DiscountState & { applied?: DiscountCheck },
  removedAt: number,
  order: { at: number; formError?: string; newTotal?: Money },
): AppliedDiscount | null {
  if (check.applied === undefined || removedAt >= check.at) return null;
  if (order.at > check.at && order.formError !== undefined) {
    if (checkoutError(order.formError).place === 'discount') return null;
    if (order.formError === 'price_changed' && order.newTotal !== undefined) {
      return { code: check.applied.code, total: order.newTotal };
    }
  }
  return { code: check.applied.code, total: check.applied.total };
}
