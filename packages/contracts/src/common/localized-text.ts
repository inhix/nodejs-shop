import { z } from 'zod';

/** Supported languages. `uk` is the default and is always present. */
export const LOCALES = ['uk', 'en'] as const;

export const localeSchema = z.enum(LOCALES).meta({ id: 'Locale' });

export type Locale = z.infer<typeof localeSchema>;

/**
 * Text stored in every language, as kept in JSONB columns. Read models for the storefront
 * return one resolved string instead; this shape is for storage and admin editing.
 */
export const localizedTextSchema = z
  .object({
    uk: z.string().trim().min(1),
    en: z.string().trim().min(1).optional(),
  })
  .meta({ id: 'LocalizedText', description: 'Ukrainian is required; English is optional.' });

export type LocalizedText = z.infer<typeof localizedTextSchema>;

/** The same shape in request bodies, where unknown keys are rejected (docs/api-conventions.md). */
export const localizedTextInputSchema = z
  .strictObject({
    uk: z.string().trim().min(1).max(200),
    en: z.string().trim().min(1).max(200).optional(),
  })
  .meta({ id: 'LocalizedTextInput', description: 'Ukrainian is required; English is optional.' });

/** Longer text in request bodies, e.g. a product description. */
export const localizedLongTextInputSchema = z
  .strictObject({
    uk: z.string().trim().min(1).max(10_000),
    en: z.string().trim().min(1).max(10_000).optional(),
  })
  .meta({ id: 'LocalizedLongTextInput' });

/** URL-safe identifier: lowercase letters, digits and single hyphens (`womens-shoes`). */
export const slugSchema = z
  .string()
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .meta({ id: 'Slug' });
