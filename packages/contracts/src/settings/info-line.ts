import { z } from 'zod';

import { versionSchema } from '../catalog/admin-categories.js';
import { lineTextSchema } from '../common/text.js';

/** Longer than this, the line takes three rows on a phone. */
export const INFO_LINE_MAX = 100;

const textSchema = z
  .strictObject({
    uk: lineTextSchema(INFO_LINE_MAX),
    en: lineTextSchema(INFO_LINE_MAX).optional(),
    ru: lineTextSchema(INFO_LINE_MAX).optional(),
  })
  .meta({ id: 'InfoLineText' });

/** A page of the shop without its language, e.g. `/delivery-payment`; never another site's `//`. */
const shopPathSchema = z.string().regex(/^\/(?!\/)/);

/** The line of information above the shop's header (#735). A hidden one keeps its text. */
export const infoLineSchema = z
  .strictObject({
    shown: z.boolean(),
    text: textSchema.nullable(),
    link: shopPathSchema.nullable(),
  })
  .meta({ id: 'InfoLine' });

export const adminInfoLineSchema = z
  .object({ ...infoLineSchema.shape, version: versionSchema })
  .meta({ id: 'AdminInfoLine' });

export const saveInfoLineRequestSchema = z
  .strictObject({
    version: versionSchema,
    shown: z.boolean(),
    text: textSchema.nullable(),
    /** As typed: a page's address, or its path. Stored as the path without its language. */
    link: lineTextSchema(500).nullable(),
  })
  .refine(({ shown, text }) => !shown || text !== null, {
    path: ['text', 'uk'],
    message: 'A line that is shown needs a text.',
  })
  .meta({ id: 'SaveInfoLineRequest' });

/** What customers see: `null` when it is off. */
export const storeInfoLineSchema = z
  .object({ line: z.object({ text: textSchema, link: shopPathSchema.nullable() }).nullable() })
  .meta({ id: 'StoreInfoLine' });

export type InfoLine = z.infer<typeof infoLineSchema>;
export type AdminInfoLine = z.infer<typeof adminInfoLineSchema>;
export type SaveInfoLineRequest = z.infer<typeof saveInfoLineRequestSchema>;
export type StoreInfoLine = z.infer<typeof storeInfoLineSchema>;
