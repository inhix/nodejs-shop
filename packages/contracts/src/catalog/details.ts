import { z } from 'zod';

import { localizedTextInputSchema, localizedTextSchema } from '../common/localized-text.js';

/**
 * A product's details and its variants' colours (ADR 0033): typed facts that the catalog filters
 * by and the cards and product page show. Each list here is the one list; labels live in the
 * apps' messages.
 */

/** Fibres a composition is made of, in the order the filter lists them. */
export const FIBRES = [
  'cotton',
  'linen',
  'viscose',
  'polyester',
  'wool',
  'silk',
  'elastane',
  'polyamide',
  'acrylic',
] as const;

export const fibreSchema = z.enum(FIBRES).meta({ id: 'Fibre' });

export type Fibre = z.infer<typeof fibreSchema>;

/** A fibre counts as the fabric's main one from this share up; below it the fabric is mixed. */
export const MAIN_FIBRE_MIN_PERCENT = 80;

/** What the Склад filter groups by: a main fibre, or `mixed` (decision 3). */
export const FIBRE_GROUPS = [...FIBRES, 'mixed'] as const;

export const fibreGroupSchema = z.enum(FIBRE_GROUPS).meta({ id: 'FibreGroup' });

export type FibreGroup = z.infer<typeof fibreGroupSchema>;

export const PATTERNS = ['plain', 'stripes', 'check', 'dots', 'floral', 'print'] as const;

export const patternSchema = z.enum(PATTERNS).meta({ id: 'Pattern' });

export type Pattern = z.infer<typeof patternSchema>;

/** The 12 colour families of the E1 filter, in its order. */
export const COLOR_FAMILIES = [
  'white',
  'beige',
  'yellow',
  'orange',
  'red',
  'pink',
  'purple',
  'blue',
  'light_blue',
  'green',
  'grey',
  'black',
] as const;

export const colorFamilySchema = z.enum(COLOR_FAMILIES).meta({ id: 'ColorFamily' });

export type ColorFamily = z.infer<typeof colorFamilySchema>;

/** At most two: a print's ground and its pattern (decision 4). */
export const MAX_COLOR_FAMILIES = 2;

export const colorFamiliesSchema = z
  .array(colorFamilySchema)
  .max(MAX_COLOR_FAMILIES)
  .refine((families) => new Set(families).size === families.length, {
    message: 'A colour family is listed once',
  })
  .meta({ id: 'ColorFamilies' });

/** The shade of a variant's colour square: `#rrggbb`, stored lower case. */
export const swatchHexSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((hex) => hex.toLowerCase())
  .meta({ id: 'SwatchHex' });

export const compositionPartSchema = z
  .object({ fibre: fibreSchema, percent: z.int().min(1).max(100) })
  .meta({ id: 'CompositionPart' });

export type CompositionPart = z.infer<typeof compositionPartSchema>;

/** Largest share first, as textile labels write it; equal shares in the fibre list's order. */
export function sortComposition(parts: readonly CompositionPart[]): CompositionPart[] {
  return [...parts].sort(
    (a, b) => b.percent - a.percent || FIBRES.indexOf(a.fibre) - FIBRES.indexOf(b.fibre),
  );
}

/** The Склад filter's group: the main fibre when it makes up at least 80%, otherwise `mixed`. */
export function fibreGroup(parts: readonly CompositionPart[]): FibreGroup {
  const [main] = sortComposition(parts);
  return main !== undefined && main.percent >= MAIN_FIBRE_MIN_PERCENT ? main.fibre : 'mixed';
}

/** Fibres with their shares, each fibre once, adding up to 100%. */
export const compositionInputSchema = z
  .array(z.strictObject({ fibre: fibreSchema, percent: z.int().min(1).max(100) }))
  .min(1)
  .max(FIBRES.length)
  .superRefine((parts, context) => {
    if (new Set(parts.map((part) => part.fibre)).size !== parts.length)
      context.addIssue({ code: 'custom', message: 'A fibre is listed once' });
    if (parts.reduce((total, part) => total + part.percent, 0) !== 100)
      context.addIssue({ code: 'custom', message: 'The shares add up to 100%' });
  })
  .meta({ id: 'CompositionInput' });

/** A fabric's usable width in centimetres (fabric only, decision 8). */
export const widthCmSchema = z.int().min(30).max(400);

/** Weight in grams per square metre (fabric only). */
export const densityGsmSchema = z.int().min(20).max(1000);

/**
 * A product's details as staff set them: every field may be left out (`null`). Sent whole: it
 * replaces the product's details, and `null` instead of the object removes them.
 */
export const productDetailsInputSchema = z
  .strictObject({
    composition: compositionInputSchema.nullable().default(null),
    widthCm: widthCmSchema.nullable().default(null),
    densityGsm: densityGsmSchema.nullable().default(null),
    pattern: patternSchema.nullable().default(null),
    /** How to wash and iron it, in a line. */
    care: localizedTextInputSchema.nullable().default(null),
  })
  .meta({ id: 'ProductDetailsInput' });

export type ProductDetailsInput = z.infer<typeof productDetailsInputSchema>;

const detailsFields = {
  /** Largest share first. Empty when not given. */
  composition: z.array(compositionPartSchema),
  /** From the composition; `null` when it is not given. */
  fibreGroup: fibreGroupSchema.nullable(),
  widthCm: z.int().nullable(),
  densityGsm: z.int().nullable(),
  pattern: patternSchema.nullable(),
};

export const adminProductDetailsSchema = z
  .object({ ...detailsFields, care: localizedTextSchema.nullable() })
  .meta({ id: 'AdminProductDetails' });

export type AdminProductDetails = z.infer<typeof adminProductDetailsSchema>;

/** As the storefront reads them, in the request's language. */
export const productDetailsSchema = z
  .object({ ...detailsFields, care: z.string().nullable() })
  .meta({ id: 'ProductDetails' });

export type ProductDetails = z.infer<typeof productDetailsSchema>;

/** A variant's colour: families for the filter, a shade for its square. */
export const variantColorFields = {
  colorFamilies: z.array(colorFamilySchema),
  swatchHex: z.string().nullable(),
};
