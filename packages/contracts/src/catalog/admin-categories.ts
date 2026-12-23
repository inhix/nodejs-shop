import { z } from 'zod';

import {
  localizedTextInputSchema,
  localizedTextSchema,
  slugSchema,
} from '../common/localized-text.js';
import { httpUrlSchema } from '../common/text.js';
import { queryInteger } from '../common/query.js';
import { uuidInputSchema } from '../common/ids.js';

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
    sortOrder: z.int(),
    /** The image staff uploaded; `null`: customers see its newest product's (#392). */
    imageUrl: httpUrlSchema.nullable(),
    version: versionSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminCategory' });

export type AdminCategory = z.infer<typeof adminCategorySchema>;

/** Every category, flat; the admin app builds the tree from `parentId` and `sortOrder`. */
export const adminCategoryListSchema = z
  .object({ items: z.array(adminCategorySchema) })
  .meta({ id: 'AdminCategoryList' });

export type AdminCategoryList = z.infer<typeof adminCategoryListSchema>;

const sortOrderSchema = z.int().min(-1_000_000).max(1_000_000);

export const createCategoryRequestSchema = z
  .strictObject({
    name: localizedTextInputSchema,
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
    slug: slugSchema.optional(),
    parentId: uuidInputSchema.nullable().optional(),
    sortOrder: sortOrderSchema.optional(),
  })
  .meta({ id: 'UpdateCategoryRequest' });

export type UpdateCategoryRequest = z.infer<typeof updateCategoryRequestSchema>;

/** `DELETE /admin/<things>/{id}?version=N`: the version the delete is based on. */
export const versionQuerySchema = z.strictObject({
  version: queryInteger(versionSchema),
});

export type VersionQuery = z.infer<typeof versionQuerySchema>;
