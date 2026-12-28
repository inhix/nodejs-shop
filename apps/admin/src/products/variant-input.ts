import type { AdminVariant, Measure } from '@shop/contracts';
import { quantityValue } from '@shop/contracts';
import { moneyToDecimal } from '@shop/ui';
import { z } from 'zod';

import { kopiykasOf } from '../staff/kopiykas';

export const VARIANT_FIELDS = [
  'color',
  'size',
  'other',
  'sku',
  'price',
  'salePrice',
  'saleStartsOn',
  'saleEndsOn',
  'family',
  'secondFamily',
  'swatchHex',
  'minQuantity',
  'quantityStep',
] as const;

export type VariantField = (typeof VARIANT_FIELDS)[number];
export type TypedVariant = Readonly<Record<VariantField, string>>;

/** Why a field was refused: message keys under `VariantForm.errors`. */
export type VariantFieldProblem =
  | 'option_invalid'
  | 'duplicate_variant'
  | 'sku_required'
  | 'sku_format'
  | 'sku_taken'
  | 'price_format'
  | 'price_step'
  | 'sale_not_lower'
  | 'sale_over'
  | 'day_required'
  | 'ends_before'
  | 'family_twice'
  | 'swatch_format'
  | 'length_format'
  | 'min_off_step';

const PROBLEMS = [
  'stale_version',
  'last_variant',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type VariantProblem = (typeof PROBLEMS)[number] | 'generic';

export function variantProblemOf(code: string): VariantProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What the last try to save came to. */
export interface VariantFormState {
  readonly saved?: boolean;
  readonly problem?: VariantProblem;
  readonly errors?: Readonly<Partial<Record<VariantField, VariantFieldProblem>>>;
  readonly typed?: TypedVariant;
}

export interface VariantDeleteState {
  readonly problem?: VariantProblem;
}

export const STOCK_FIELDS = ['available', 'reason'] as const;
export type StockField = (typeof STOCK_FIELDS)[number];
export type StockFieldProblem = 'length_format' | 'pieces_format' | 'reason_required';

const STOCK_PROBLEMS = ['stock_changed', 'not_found', 'forbidden', 'unavailable'] as const;
export type StockProblem = (typeof STOCK_PROBLEMS)[number] | 'generic';

export function stockProblemOf(code: string): StockProblem {
  return STOCK_PROBLEMS.find((known) => known === code) ?? 'generic';
}

export interface StockFormState {
  readonly saved?: boolean;
  readonly problem?: StockProblem;
  readonly errors?: Readonly<Partial<Record<StockField, StockFieldProblem>>>;
  readonly typed?: Readonly<Record<StockField, string>>;
}

/**
 * A quantity as staff type it, in the measure's quantities: whole pieces, or metres down to 10 cm
 * ("45,3" is 453). `null` when it is not one.
 */
export function quantityOf(measure: Measure, typed: string): number | null {
  const text = typed.replaceAll(/\s/g, '');
  if (measure === 'piece') return /^\d{1,9}$/.test(text) ? Number(text) : null;
  const match = /^(\d{1,8})(?:[.,](\d)0*)?$/.exec(text);
  return match === null ? null : Number(`${match[1] ?? ''}${match[2] ?? '0'}`);
}

/** The same quantity as a field shows it. */
export function quantityText(measure: Measure, quantity: number): string {
  return String(quantityValue(measure, quantity).value).replace('.', ',');
}

const otherSchema = z.array(z.tuple([z.string(), z.string()]));

/** Options besides colour and size, which only older products have, as `[key, value]` pairs. */
export function otherOptionsIn(text: string): z.infer<typeof otherSchema> {
  try {
    return otherSchema.catch([]).parse(JSON.parse(text));
  } catch {
    return [];
  }
}

/** A saved variant as the form's fields hold it; without one, an empty form. */
export function variantFieldsOf(variant?: AdminVariant): Record<VariantField, string> {
  const { color = '', size = '', ...other } = variant?.attributes ?? {};
  const price = variant === undefined ? undefined : (variant.pricePerMetre ?? variant.price);
  // A sale that is over is no longer in the form: saving it empty clears the record.
  const sale = variant?.sale?.state === 'ended' ? null : variant?.sale;
  const salePrice = sale?.pricePerMetre ?? sale?.price;
  return {
    color,
    size,
    other: JSON.stringify(Object.entries(other)),
    sku: variant?.sku ?? '',
    price: price === undefined ? '' : moneyToDecimal(price).replace('.', ','),
    salePrice: salePrice === undefined ? '' : moneyToDecimal(salePrice).replace('.', ','),
    saleStartsOn: sale?.startsOn ?? '',
    saleEndsOn: sale?.endsOn ?? '',
    family: variant?.colorFamilies[0] ?? '',
    secondFamily: variant?.colorFamilies[1] ?? '',
    swatchHex: variant?.swatchHex ?? '',
    minQuantity: variant === undefined ? '0,5' : quantityText('length', variant.minQuantity),
    quantityStep: variant === undefined ? '0,1' : quantityText('length', variant.quantityStep),
  };
}

/** The typed sale (#752); no sale while all three fields are empty. */
function saleInput({ salePrice, saleStartsOn, saleEndsOn }: TypedVariant) {
  if (`${salePrice}${saleStartsOn}${saleEndsOn}`.trim() === '') return null;
  return {
    price: { amount: kopiykasOf(salePrice), currency: 'UAH' },
    startsOn: saleStartsOn,
    endsOn: saleEndsOn,
  };
}

/** The typed variant as the API takes it, for adding and for changing. Not yet checked. */
export function variantInput(measure: Measure, typed: TypedVariant) {
  const price = { amount: kopiykasOf(typed.price), currency: 'UAH' };
  const options: [string, string][] = [
    ['color', typed.color],
    ['size', typed.size],
    ...otherOptionsIn(typed.other),
  ];
  return {
    sku: typed.sku,
    sale: saleInput(typed),
    attributes: Object.fromEntries(options.filter(([, value]) => value.trim() !== '')),
    colorFamilies: [typed.family, typed.secondFamily].filter((family) => family !== ''),
    swatchHex: typed.swatchHex === '' ? null : typed.swatchHex,
    ...(measure === 'length'
      ? {
          pricePerMetre: price,
          minQuantity: quantityOf('length', typed.minQuantity),
          quantityStep: quantityOf('length', typed.quantityStep),
        }
      : { price }),
  };
}
