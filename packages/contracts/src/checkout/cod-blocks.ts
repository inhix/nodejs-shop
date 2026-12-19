import { z } from 'zod';

import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { lineTextSchema } from '../common/text.js';

/**
 * Cash on delivery blocked for a phone or an account (#299, #236 decision 13): staff's switch for
 * customers who keep refusing parcels. Card payment still works for them.
 */
export const adminCodBlockSchema = z
  .object({
    id: z.uuid(),
    /** E.164; null for an account block. */
    phone: z.string().nullable(),
    /** The account; null for a phone block. */
    userId: z.uuid().nullable(),
    reason: z.string(),
    createdBy: z.uuid(),
    createdAt: z.iso.datetime(),
    /** When it was lifted, and by whom; null while active. */
    liftedAt: z.iso.datetime().nullable(),
    liftedBy: z.uuid().nullable(),
  })
  .meta({ id: 'AdminCodBlock' });

export type AdminCodBlock = z.infer<typeof adminCodBlockSchema>;

export const adminCodBlockListSchema = paginatedSchema(adminCodBlockSchema).meta({
  id: 'AdminCodBlockList',
});

export type AdminCodBlockList = z.infer<typeof adminCodBlockListSchema>;

/** `GET /admin/cod-blocks`: newest first; `phone` in any Ukrainian spelling; `active` filters. */
export const adminCodBlockListQuerySchema = paginationQuerySchema.extend({
  phone: z.string().trim().min(1).max(40).optional(),
  active: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export type AdminCodBlockListQuery = z.infer<typeof adminCodBlockListQuerySchema>;

/** `POST /admin/cod-blocks`: a phone (any Ukrainian spelling) or an account, and why. */
export const createCodBlockRequestSchema = z
  .strictObject({
    phone: z.string().trim().min(1).max(40).optional(),
    userId: z.uuid().optional(),
    reason: lineTextSchema(500).refine((text) => text.length >= 3, 'At least 3 characters.'),
  })
  .refine((body) => (body.phone === undefined) !== (body.userId === undefined), {
    message: 'Give either phone or userId.',
    path: ['phone'],
  })
  .meta({ id: 'CreateCodBlockRequest' });

export type CreateCodBlockRequest = z.infer<typeof createCodBlockRequestSchema>;
