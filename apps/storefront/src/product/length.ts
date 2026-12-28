import { maxLineQuantity, quantityFits, STEPS_PER_METRE } from '@shop/contracts';
import type { Locale, QuantityRule } from '@shop/contracts';

/**
 * Fabric lengths on the storefront (ADR 0032): quantities are whole 10 cm steps (13 = 1.3 m).
 * Pure, so the product page's picker and its server action read a length the same way.
 */

/** The quick length buttons, in steps: 1 m, 2 m and 5 m (owner, #374). */
const QUICK_LENGTHS = [10, 20, 50] as const;

/**
 * A length as typed, in steps: "1,3" or "1.3" (metres, at most one decimal) is 13. `null` for
 * anything else, including finer than 10 cm ("1,35"): it is not rounded (#374, decision 1).
 */
export function parseLength(text: string): number | null {
  const match = /^(\d{1,3})(?:[.,](\d))?$/.exec(text.trim());
  if (match === null) return null;
  const steps = Number(match[1]) * STEPS_PER_METRE + Number(match[2] ?? '0');
  return steps > 0 ? steps : null;
}

/** A length in steps as the field shows it, in the page's language: 13 → "1,3" / "1.3". */
export function lengthText(steps: number, locale: Locale): string {
  const metres = Math.floor(steps / STEPS_PER_METRE);
  const tenths = steps % STEPS_PER_METRE;
  return tenths === 0
    ? String(metres)
    : `${String(metres)}${locale === 'en' ? '.' : ','}${String(tenths)}`;
}

/** The quick lengths this fabric can be cut to: within its line limit, minimum and step. */
export function quickLengths(rule: QuantityRule): number[] {
  return QUICK_LENGTHS.filter((steps) => quantityFits(rule, steps));
}

/**
 * The nearest length this fabric can be cut to, at or above `wanted` and at least the minimum:
 * what "Змінити на …" offers for a line that no longer fits. `null` when none fits the line.
 */
export function nearestFittingLength(rule: QuantityRule, wanted: number): number | null {
  const from = Math.max(wanted, rule.minQuantity);
  const steps = Math.ceil((from - rule.minQuantity) / rule.quantityStep);
  const length = rule.minQuantity + steps * rule.quantityStep;
  return length <= maxLineQuantity(rule.measure) ? length : null;
}
