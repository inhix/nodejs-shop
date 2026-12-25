import { z } from 'zod';

/**
 * How a variant is counted (ADR 0032). `piece`: whole items, as every product was before
 * fabric. `length`: fabric, in whole steps of 10 cm, so a quantity of 13 is 1.3 m and a stock
 * level of 1000 is a 100 m roll. Quantities stay whole numbers for both.
 */
export const MEASURES = ['piece', 'length'] as const;

export const measureSchema = z
  .enum(MEASURES)
  .meta({ id: 'Measure', description: 'piece: whole items; length: steps of 10 cm (ADR 0032).' });

export type Measure = z.infer<typeof measureSchema>;

/** A length is counted in steps of 10 cm: ten to the metre. */
export const STEPS_PER_METRE = 10;

/** The most a fabric line may hold: 100 m. */
export const MAX_LENGTH_QUANTITY = 100 * STEPS_PER_METRE;

/** A new fabric variant's minimum cut (0.5 m) and step (10 cm) unless staff set others. */
export const DEFAULT_LENGTH_MIN_QUANTITY = 5;
export const DEFAULT_LENGTH_QUANTITY_STEP = 1;

/** A fabric's minimum or step, in 10 cm steps: at least one, at most a whole 100 m line. */
export const lengthQuantitySchema = z.int().min(1).max(MAX_LENGTH_QUANTITY);

/**
 * Whether staff may save this minimum with this step: a multiple of it. Then any two lengths that
 * can be cut add up to one that can, so nothing a customer adds twice is refused (#425 N9).
 * Fabric saved before the rule may break it, so never assume it of a stored variant.
 */
export function minFitsStep(minQuantity: number, quantityStep: number): boolean {
  return minQuantity % quantityStep === 0;
}

export const MIN_OFF_STEP_MESSAGE = 'The minimum must be a multiple of the step';

/** The stored price per 10 cm for a price per metre that passed `pricePerMetreInputSchema`. */
export function pricePerStep(pricePerMetre: number): number {
  if (!Number.isInteger(pricePerMetre / STEPS_PER_METRE)) {
    throw new RangeError(
      `A price per metre must be a multiple of 10 kopiykas: ${String(pricePerMetre)}`,
    );
  }
  return pricePerMetre / STEPS_PER_METRE;
}

/** The price per metre of a stored price per 10 cm. */
export function pricePerMetre(pricePerStepAmount: number): number {
  return pricePerStepAmount * STEPS_PER_METRE;
}

/**
 * A quantity as people read it: pieces as they are, lengths in metres (13 → 1.3 m). For display
 * only: each app formats the number for its language; quantities themselves stay whole.
 */
export function quantityValue(
  measure: Measure,
  quantity: number,
): { value: number; unit: 'piece' | 'metre' } {
  return measure === 'length'
    ? { value: quantity / STEPS_PER_METRE, unit: 'metre' }
    : { value: quantity, unit: 'piece' };
}
