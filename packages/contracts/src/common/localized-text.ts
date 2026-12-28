import { z } from 'zod';

import { MAX_TEXT_IMAGES, textImages } from './text-images.js';
import { lineTextSchema, longTextSchema } from './text.js';

/** Supported languages. `uk` is the default and is always present. */
export const LOCALES = ['uk', 'en', 'ru'] as const;

/** The default language: the storefront serves it without a URL prefix (ADR 0025). */
export const DEFAULT_LOCALE = 'uk' satisfies (typeof LOCALES)[number];

/** What a text may be translated into: every language but the default one. */
export const TRANSLATION_LOCALES = LOCALES.filter(
  (locale): locale is Exclude<(typeof LOCALES)[number], typeof DEFAULT_LOCALE> =>
    locale !== DEFAULT_LOCALE,
);

/**
 * The languages the shop has pages in. Russian follows once its texts are there (#729); until then
 * it is in no setting or link, while staff already write its texts.
 */
export const SHOP_LOCALES = ['uk', 'en'] as const satisfies readonly (typeof LOCALES)[number][];

export const shopLocaleSchema = z.enum(SHOP_LOCALES);

export type ShopLocale = z.infer<typeof shopLocaleSchema>;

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
    ru: z.string().trim().min(1).optional(),
  })
  .meta({
    id: 'LocalizedText',
    description: 'Ukrainian is required; the other languages are optional.',
  });

export type LocalizedText = z.infer<typeof localizedTextSchema>;

/** The same shape in request bodies, where unknown keys are rejected (docs/api-conventions.md). */
export const localizedTextInputSchema = z
  .strictObject({
    uk: lineTextSchema(200),
    en: lineTextSchema(200).optional(),
    ru: lineTextSchema(200).optional(),
  })
  .meta({
    id: 'LocalizedTextInput',
    description: 'Ukrainian is required; the other languages are optional.',
  });

/** A formatted text (ADR 0044), which may have images. */
const formattedTextSchema = longTextSchema(10_000)
  .refine(
    (text) => textImages(text).length <= MAX_TEXT_IMAGES,
    `At most ${String(MAX_TEXT_IMAGES)} images in a text.`,
  )
  .refine(
    (text) => textImages(text).every(({ alt }) => alt.trim() !== ''),
    'Every image needs a description.',
  );

/** The formatted text of a product or a category in request bodies. */
export const localizedLongTextInputSchema = z
  .strictObject({
    uk: formattedTextSchema,
    en: formattedTextSchema.optional(),
    ru: formattedTextSchema.optional(),
  })
  .meta({ id: 'LocalizedLongTextInput' });

/**
 * A page's description for search engines (#630). They show about 160 characters; the admin warns
 * above that, and this only keeps out what is not a description at all.
 */
export const localizedSearchDescriptionInputSchema = z
  .strictObject({
    uk: lineTextSchema(500),
    en: lineTextSchema(500).optional(),
    ru: lineTextSchema(500).optional(),
  })
  .meta({ id: 'LocalizedSearchDescriptionInput' });

/** URL-safe identifier: lowercase letters, digits and single hyphens (`womens-shoes`). */
export const slugSchema = z
  .string()
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .meta({ id: 'Slug' });
