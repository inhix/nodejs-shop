import type { DiscountKind } from '@shop/contracts';

/** An order still costs at least this much after a discount (#271, decision 4): 1 UAH. */
export const MIN_TOTAL_AFTER_DISCOUNT = 100;

/**
 * Kopiykas a code takes off `subtotal` (ADR 0026): a percent rounds down to the kopiyka, never
 * in the shop's disfavour; a fixed amount is capped so the order still costs 1 UAH. 0 when the
 * code would take nothing off (the caller refuses it as not applicable).
 */
export function discountAmount(
  code: { readonly kind: DiscountKind; readonly value: number },
  subtotal: number,
): number {
  const ceiling = Math.max(0, subtotal - MIN_TOTAL_AFTER_DISCOUNT);
  const raw = code.kind === 'percent' ? Math.floor((subtotal * code.value) / 100) : code.value;
  return Math.min(raw, ceiling);
}
