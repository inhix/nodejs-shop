import type { Money } from '@shop/contracts';

/** A product's stored sample price as money (ADR 0034); every catalog price is in hryvnias. */
export function samplePriceOf(amount: number | null): Money | null {
  return amount === null ? null : { amount, currency: 'UAH' };
}
