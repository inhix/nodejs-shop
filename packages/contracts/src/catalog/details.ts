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

/**
 * The Ширина filter's ranges (E1): `narrow` under 150 cm, `medium` 150–200 cm, `wide` over 200.
 * Each range's bounds are in `WIDTH_RANGE_BOUNDS`, inclusive, for the API and the labels.
 */
export const WIDTH_RANGES = ['narrow', 'medium', 'wide'] as const;

export const widthRangeSchema = z.enum(WIDTH_RANGES).meta({ id: 'WidthRange' });

export type WidthRange = z.infer<typeof widthRangeSchema>;

export const WIDTH_RANGE_BOUNDS: Readonly<Record<WidthRange, { min: number; max: number }>> = {
  narrow: { min: 30, max: 149 },
  medium: { min: 150, max: 200 },
  wide: { min: 201, max: 400 },
};

/** The Щільність filter's ranges (E1): `light` under 120 g/m², `medium` 120–199, `heavy` from 200. */
export const DENSITY_RANGES = ['light', 'medium', 'heavy'] as const;

export const densityRangeSchema = z.enum(DENSITY_RANGES).meta({ id: 'DensityRange' });

export type DensityRange = z.infer<typeof densityRangeSchema>;

export const DENSITY_RANGE_BOUNDS: Readonly<Record<DensityRange, { min: number; max: number }>> = {
  light: { min: 20, max: 119 },
  medium: { min: 120, max: 199 },
  heavy: { min: 200, max: 1000 },
};

/** A fabric's usable width in centimetres (fabric only, decision 8). */
export const widthCmSchema = z.int().min(30).max(400);

/** Weight in grams per square metre (fabric only). */
export const densityGsmSchema = z.int().min(20).max(1000);

/** At most this many extra spec rows on a product (#385). */
export const MAX_EXTRA_SPECS = 20;

/**
 * Extra spec rows beyond the typed details (#385): a label and a value, each in Ukrainian and
 * optionally English ("Плетіння: полотняне"). Shown on the product page, never filtered by.
 */
export const extraSpecInputSchema = z
  .strictObject({ label: localizedTextInputSchema, value: localizedTextInputSchema })
  .meta({ id: 'ExtraSpecInput' });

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
    /** Extra rows, in their order (#385); `[]` when none. */
    extra: z.array(extraSpecInputSchema).max(MAX_EXTRA_SPECS).default([]),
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
  .object({
    ...detailsFields,
    care: localizedTextSchema.nullable(),
    extra: z.array(z.object({ label: localizedTextSchema, value: localizedTextSchema })),
  })
  .meta({ id: 'AdminProductDetails' });

export type AdminProductDetails = z.infer<typeof adminProductDetailsSchema>;

/** As the storefront reads them, in the request's language. */
export const productDetailsSchema = z
  .object({
    ...detailsFields,
    care: z.string().nullable(),
    /** In the request's language (#385). */
    extra: z.array(z.object({ label: z.string(), value: z.string() })),
  })
  .meta({ id: 'ProductDetails' });

export type ProductDetails = z.infer<typeof productDetailsSchema>;

/** A variant's colour: families for the filter, a shade for its square. */
export const variantColorFields = {
  colorFamilies: z.array(colorFamilySchema),
  swatchHex: z.string().nullable(),
};
