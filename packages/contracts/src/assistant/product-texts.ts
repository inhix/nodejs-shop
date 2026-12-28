import { z } from 'zod';

import {
  compositionInputSchema,
  densityGsmSchema,
  patternSchema,
  widthCmSchema,
} from '../catalog/details.js';
import { TRANSLATION_LOCALES } from '../common/localized-text.js';
import { lineTextSchema, longTextSchema } from '../common/text.js';

export const PRODUCT_TEXT_HINT_MAX = 300;
export const PRODUCT_TEXT_COLORS_MAX = 30;

/** What the product form says now, saved or not. What is empty there is left out here. */
const productFactsSchema = z.strictObject({
  name: lineTextSchema(200),
  category: lineTextSchema(200).optional(),
  composition: compositionInputSchema.optional(),
  widthCm: widthCmSchema.optional(),
  densityGsm: densityGsmSchema.optional(),
  pattern: patternSchema.optional(),
  colors: z.array(lineTextSchema(100)).max(PRODUCT_TEXT_COLORS_MAX).default([]),
});

export type ProductFacts = z.infer<typeof productFactsSchema>;

export const PRODUCT_TEXT_ACTIONS = ['write', 'improve', 'shorten', 'translate'] as const;

export type ProductTextAction = (typeof PRODUCT_TEXT_ACTIONS)[number];

/**
 * `POST /admin/assistant/product-texts` (#563): writes, improves or shortens the Ukrainian
 * description, or translates the name and the description.
 */
export const productTextRequestSchema = z
  .strictObject({
    action: z.enum(PRODUCT_TEXT_ACTIONS),
    /** The language of a translation; English without it. */
    into: z.enum(TRANSLATION_LOCALES).optional(),
    product: productFactsSchema,
    /** The Ukrainian description now. Not used for `write`. */
    description: longTextSchema(10_000).optional(),
    /** What the person wants said, in their own words. Only for `write`. */
    hint: lineTextSchema(PRODUCT_TEXT_HINT_MAX).optional(),
  })
  .refine(
    ({ action, description }) =>
      description !== undefined || (action !== 'improve' && action !== 'shorten'),
    { path: ['description'], message: 'There is no text to improve or shorten' },
  );

export type ProductTextRequest = z.infer<typeof productTextRequestSchema>;

/**
 * A suggestion: nothing is saved. A translation has the `name`, and the `description` when there
 * was one to translate; everything else has only the `description`.
 */
export const productTextSchema = z.object({
  name: lineTextSchema(200).optional(),
  description: longTextSchema(10_000).optional(),
});

export type ProductText = z.infer<typeof productTextSchema>;
