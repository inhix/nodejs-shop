import type { BulkPriceChange } from '@shop/contracts';
import { MAX_KOPIYKAS } from '@shop/contracts';

const KOPIYKAS_PER_HRYVNIA = 100;
const BASIS_POINTS = 10_000;

export type NewPrice = number | 'price_too_low' | 'price_too_high';

/**
 * A price after a bulk change, in kopiykas (#725). What is worked out is rounded to a whole
 * hryvnia, half up; a price typed by staff stays as typed. Integers throughout: the largest
 * product, a price times eleven times 10 000, is far below 2^53.
 */
export function changedPrice(current: number, change: BulkPriceChange): NewPrice {
  if (change.how === 'fixed') return change.amount;
  const next =
    change.how === 'amount'
      ? toHryvnia(current + change.amount, 1)
      : toHryvnia(current * (BASIS_POINTS + change.basisPoints), BASIS_POINTS);
  if (next <= 0) return 'price_too_low';
  return next > MAX_KOPIYKAS ? 'price_too_high' : next;
}

/** `kopiykas / divisor` to the nearest whole hryvnia, in kopiykas; nothing for a negative one. */
function toHryvnia(kopiykas: number, divisor: number): number {
  if (kopiykas <= 0) return 0;
  const hryvnia = divisor * KOPIYKAS_PER_HRYVNIA;
  const rest = kopiykas % hryvnia;
  return ((kopiykas - rest) / hryvnia + (rest * 2 >= hryvnia ? 1 : 0)) * KOPIYKAS_PER_HRYVNIA;
}
