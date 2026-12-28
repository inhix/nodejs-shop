import { z } from 'zod';

import { localizedTextInputSchema, localizedTextSchema } from '../common/localized-text.js';
import { lineTextSchema } from '../common/text.js';
import { versionSchema } from './admin-categories.js';
import { MAX_EXTRA_SPECS } from './details.js';

/**
 * A template for product details (#719): the names of a product's extra rows ("Плетіння"), without
 * values. It only starts a form, so changing or deleting one changes no product.
 */
export const detailsTemplateSchema = z
  .object({
    id: z.uuid(),
    /** For staff only, so in one language. */
    name: z.string(),
    fields: z.array(localizedTextSchema),
    version: versionSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'DetailsTemplate' });

export type DetailsTemplate = z.infer<typeof detailsTemplateSchema>;

/** `GET /admin/details-templates`: all of them, by name. */
export const detailsTemplateListSchema = z
  .object({ items: z.array(detailsTemplateSchema) })
  .meta({ id: 'DetailsTemplateList' });

export type DetailsTemplateList = z.infer<typeof detailsTemplateListSchema>;

const nameSchema = lineTextSchema(100);

const fieldsSchema = z
  .array(localizedTextInputSchema)
  .min(1)
  .max(MAX_EXTRA_SPECS)
  .refine(
    (fields) => new Set(fields.map(({ uk }) => uk.toLowerCase())).size === fields.length,
    'A field is listed once',
  );

/** `POST /admin/details-templates`. */
export const createDetailsTemplateRequestSchema = z
  .strictObject({ name: nameSchema, fields: fieldsSchema })
  .meta({ id: 'CreateDetailsTemplateRequest' });

export type CreateDetailsTemplateRequest = z.infer<typeof createDetailsTemplateRequestSchema>;

/** `PATCH /admin/details-templates/{id}`: `fields` replaces the whole list. */
export const updateDetailsTemplateRequestSchema = z
  .strictObject({
    version: versionSchema,
    name: nameSchema.optional(),
    fields: fieldsSchema.optional(),
  })
  .meta({ id: 'UpdateDetailsTemplateRequest' });

export type UpdateDetailsTemplateRequest = z.infer<typeof updateDetailsTemplateRequestSchema>;
