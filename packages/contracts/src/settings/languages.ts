import { z } from 'zod';

import { versionSchema } from '../catalog/admin-categories.js';
import { DEFAULT_LOCALE, SHOP_LOCALES, shopLocaleSchema } from '../common/localized-text.js';
import type { ShopLocale } from '../common/localized-text.js';

/** The languages an administrator can turn off (#729): all but the main one. */
export const OPTIONAL_LOCALES = SHOP_LOCALES.filter(
  (locale): locale is Exclude<ShopLocale, typeof DEFAULT_LOCALE> => locale !== DEFAULT_LOCALE,
);

export type OptionalLocale = (typeof OPTIONAL_LOCALES)[number];

const optionalLocaleSchema = z.enum(OPTIONAL_LOCALES).meta({ id: 'OptionalLocale' });

/** What is turned off, so that a language the shop gets later is on by itself. */
export const adminLanguagesSchema = z
  .object({ off: z.array(optionalLocaleSchema), version: versionSchema })
  .meta({ id: 'AdminLanguages' });

export type AdminLanguages = z.infer<typeof adminLanguagesSchema>;

export const saveLanguagesRequestSchema = z
  .strictObject({
    version: versionSchema,
    off: z
      .array(optionalLocaleSchema)
      .refine((off) => new Set(off).size === off.length, 'Each language once.'),
  })
  .meta({ id: 'SaveLanguagesRequest' });

export type SaveLanguagesRequest = z.infer<typeof saveLanguagesRequestSchema>;

/** The languages customers can choose, the main one first. */
export const storeLanguagesSchema = z
  .object({ languages: z.array(shopLocaleSchema).min(1) })
  .meta({ id: 'StoreLanguages' });

export type StoreLanguages = z.infer<typeof storeLanguagesSchema>;
