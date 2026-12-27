import { z } from 'zod';

import {
  localizedLongTextInputSchema,
  localizedSearchDescriptionInputSchema,
  localizedTextInputSchema,
  localizedTextSchema,
  slugSchema,
} from '../common/localized-text.js';
import { httpUrlSchema } from '../common/text.js';
import { queryInteger } from '../common/query.js';
import { uuidInputSchema } from '../common/ids.js';
import { photoCopySchema } from './catalog.js';

/** Categories nest at most this deep: Clothing → Women → Shoes → Boots (#72). */
export const MAX_CATEGORY_DEPTH = 4;

/** A version from an earlier read; an edit based on an older one is refused (409). */
export const versionSchema = z.int().min(1).meta({ id: 'Version' });

/** A category as staff see it: every language, the tree position and the version. */
export const adminCategorySchema = z
  .object({
    id: z.uuid(),
    parentId: z.uuid().nullable(),
    slug: slugSchema,
    name: localizedTextSchema,
    /** Shown under its products (#630): paragraphs, no markup. */
    description: localizedTextSchema.nullable(),
    /** For search engines; `null`: made from the name and the description. */
    seoTitle: localizedTextSchema.nullable(),
    seoDescription: localizedTextSchema.nullable(),
    sortOrder: z.int(),
    /** The image staff uploaded; `null`: customers see its newest product's (#392). */
    imageUrl: httpUrlSchema.nullable(),
    /** Its smaller copies; empty without an image too. */
    imageCopies: z.array(photoCopySchema),
    version: versionSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminCategory' });

export type AdminCategory = z.infer<typeof adminCategorySchema>;

/** A category in staff's list, with what is in it (#442). */
export const adminCategoryListItemSchema = adminCategorySchema
  .extend({
    /** Its own products that are not deleted, drafts included; not those of its subcategories. */
    productCount: z.int().min(0),
  })
  .meta({ id: 'AdminCategoryListItem' });

export type AdminCategoryListItem = z.infer<typeof adminCategoryListItemSchema>;

/** Every category, flat; the admin app builds the tree from `parentId` and `sortOrder`. */
export const adminCategoryListSchema = z
  .object({ items: z.array(adminCategoryListItemSchema) })
  .meta({ id: 'AdminCategoryList' });

export type AdminCategoryList = z.infer<typeof adminCategoryListSchema>;

const sortOrderSchema = z.int().min(-1_000_000).max(1_000_000);

export const createCategoryRequestSchema = z
  .strictObject({
    name: localizedTextInputSchema,
    description: localizedLongTextInputSchema.nullable().default(null),
    seoTitle: localizedTextInputSchema.nullable().default(null),
    seoDescription: localizedSearchDescriptionInputSchema.nullable().default(null),
    /** Generated from the Ukrainian name when omitted. */
    slug: slugSchema.optional(),
    parentId: uuidInputSchema.nullable().default(null),
    sortOrder: sortOrderSchema.default(0),
  })
  .meta({ id: 'CreateCategoryRequest' });

export type CreateCategoryRequest = z.infer<typeof createCategoryRequestSchema>;

/** Only the fields to change, plus the version they are based on. `parentId: null` = top level. */
export const updateCategoryRequestSchema = z
  .strictObject({
    version: versionSchema,
    name: localizedTextInputSchema.optional(),
    /** `null` removes it, as for the two below. */
    description: localizedLongTextInputSchema.nullable().optional(),
    seoTitle: localizedTextInputSchema.nullable().optional(),
    seoDescription: localizedSearchDescriptionInputSchema.nullable().optional(),
    slug: slugSchema.optional(),
    parentId: uuidInputSchema.nullable().optional(),
    sortOrder: sortOrderSchema.optional(),
  })
  .meta({ id: 'UpdateCategoryRequest' });

export type UpdateCategoryRequest = z.infer<typeof updateCategoryRequestSchema>;

/** `PUT /admin/categories/order`: all the subcategories of one parent, in their new order (#442). */
export const orderCategoriesRequestSchema = z
  .strictObject({
    /** `null` = the top level. */
    parentId: uuidInputSchema.nullable(),
    ids: z
      .array(uuidInputSchema)
      .min(1)
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, { error: 'IDs must not repeat.' }),
  })
  .meta({ id: 'OrderCategoriesRequest' });

export type OrderCategoriesRequest = z.infer<typeof orderCategoriesRequestSchema>;

/** `DELETE /admin/<things>/{id}?version=N`: the version the delete is based on. */
export const versionQuerySchema = z.strictObject({
  version: queryInteger(versionSchema),
});

export type VersionQuery = z.infer<typeof versionQuerySchema>;
