import type { Money } from '@shop/contracts';

import type { DiscountState } from './discount-actions';
import { checkoutError } from './checkout-errors';

export interface AppliedDiscount {
  readonly code: string;
  /** What the customer pays: the API's total with the discount. */
  readonly total: Money;
}

/** What a refused order left of its discount: the total to confirm, `null` for a refused code. */
export interface OrderDiscount {
  readonly code: string;
  readonly total: Money | null;
}

/** The part of the checkout's state the discount depends on. */
interface OrderResult {
  readonly at: number;
  readonly formError?: string;
  readonly discount?: OrderDiscount;
}

/**
 * The discount on the order now (#330), derived from the latest results instead of copied into
 * state: the last check that applied, unless the customer removed it, or as a later refused
 * order left it. `removedCheck` is the `at` of the check that was removed: the server's time
 * again, never this device's clock, which can run behind it (#430 P10).
 */
export function appliedDiscount(
  check: DiscountState,
  removedCheck: number | null,
  order: OrderResult,
): AppliedDiscount | null {
  if (check.applied === undefined || removedCheck === check.at) return null;
  const { code, total } = check.applied;
  if (order.at <= check.at || order.discount?.code !== code) return { code, total };
  return order.discount.total === null ? null : { code, total: order.discount.total };
}

/**
 * The discount after a refused order: dropped when the code was refused, at the new total after
 * `price_changed` (#245), otherwise as sent. An order sent without a code keeps what the refusal
 * before it said, so neither a refused code nor an old total comes back (#430 P9).
 */
export function discountAfterRefusal(
  sent: AppliedDiscount | undefined,
  previous: OrderDiscount | undefined,
  error?: string,
  newTotal?: Money,
): OrderDiscount | undefined {
  if (sent === undefined) return previous;
  if (error !== undefined && checkoutError(error).place === 'discount') {
    return { code: sent.code, total: null };
  }
  return newTotal === undefined ? sent : { code: sent.code, total: newTotal };
}

/** Why a code does not apply, and the code itself, so a typo can be corrected (#430 P11). */
export interface RefusedDiscount {
  readonly code: string;
  readonly error: string;
  readonly minOrder?: Money;
}

/** The refusal the discount field shows: the order's if it is newer, or the last check's. */
export function refusedDiscount(check: DiscountState, order: OrderResult): RefusedDiscount | null {
  if (
    order.at > check.at &&
    order.formError !== undefined &&
    checkoutError(order.formError).place === 'discount'
  ) {
    return { code: order.discount?.code ?? '', error: order.formError };
  }
  if (check.error === undefined) return null;
  return {
    code: check.refusedCode ?? '',
    error: check.error,
    ...(check.minOrder !== undefined && { minOrder: check.minOrder }),
  };
}
