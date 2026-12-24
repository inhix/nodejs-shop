import type { AdminDiscountCode } from '@shop/contracts';

type Rules = Pick<
  AdminDiscountCode,
  'active' | 'startsAt' | 'endsAt' | 'maxRedemptions' | 'redemptionCount'
>;

/** Whether a code works now, or the first reason staff should know why not. */
export type DiscountState = 'works' | 'off' | 'ended' | 'used_up' | 'not_started';

export function discountState(code: Rules, now = Date.now()): DiscountState {
  if (!code.active) return 'off';
  if (code.endsAt !== null && Date.parse(code.endsAt) <= now) return 'ended';
  if (code.maxRedemptions !== null && code.redemptionCount >= code.maxRedemptions) return 'used_up';
  if (code.startsAt !== null && Date.parse(code.startsAt) > now) return 'not_started';
  return 'works';
}
