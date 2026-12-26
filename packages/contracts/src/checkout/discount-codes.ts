import { z } from 'zod';

import { moneySchema } from '../catalog/catalog.js';
import { versionSchema } from '../catalog/admin-categories.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { timeInputSchema } from '../common/time.js';

/**
 * Discount codes (#236 decision 12, #271): a fixed amount or a percent off the subtotal, one per
 * order, no stacking, no product-specific codes.
 */
export const DISCOUNT_KINDS = ['percent', 'fixed'] as const;

export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

/**
 * What a customer types: letters, digits and hyphens, 4–32 characters, any case. Stored and
 * compared upper-cased (#271, decision 6).
 */
export const discountCodeTextSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{4,32}$/, 'Letters, digits and hyphens, 4–32 characters.')
  .transform((code) => code.toUpperCase());

/** At most this many kopiykas off (1 000 000 UAH); far above any order. */
const MAX_AMOUNT_OFF = 100_000_000;

const fixedOff = z.strictObject({
  kind: z.literal('fixed'),
  /** Kopiykas off the subtotal. */
  amount: z.int().min(1).max(MAX_AMOUNT_OFF),
});
const percentOff = z.strictObject({
  kind: z.literal('percent'),
  /** Whole percent off the subtotal, 1–100. */
  percent: z.int().min(1).max(100),
});

/** How much a code takes off: a fixed amount or a percent. */
export const discountValueSchema = z
  .discriminatedUnion('kind', [fixedOff, percentOff])
  .meta({ id: 'DiscountValue' });

export type DiscountValue = z.infer<typeof discountValueSchema>;

/** The rules a code is used under; every field can change at any time (#271, decision 6). */
const rulesShape = {
  /** Kopiykas the subtotal must reach; 0 for any order. */
  minOrderAmount: z.int().min(0).max(MAX_AMOUNT_OFF),
  /** When it starts and stops working; null for no limit on that side. */
  startsAt: timeInputSchema.nullable(),
  endsAt: timeInputSchema.nullable(),
  /** Uses in all; null for no limit. Each customer may use a code once (4l-2). */
  maxRedemptions: z.int().min(1).max(1_000_000).nullable(),
  /** An inactive code works for nobody; deactivating is how a used code is retired. */
  active: z.boolean(),
  /** For staff only, e.g. "Instagram, December". */
  note: z.string().trim().max(200).nullable(),
};

const validWindow = (rules: { startsAt?: string | null; endsAt?: string | null }) =>
  rules.startsAt == null ||
  rules.endsAt == null ||
  Date.parse(rules.endsAt) > Date.parse(rules.startsAt);
const windowIssue = { message: 'endsAt must be after startsAt.', path: ['endsAt'] };

/** A code as staff see it. */
export const adminDiscountCodeSchema = z
  .object({
    id: z.uuid(),
    code: z.string(),
    value: discountValueSchema,
    minOrder: moneySchema,
    startsAt: z.iso.datetime({ offset: true }).nullable(),
    endsAt: z.iso.datetime({ offset: true }).nullable(),
    maxRedemptions: z.int().nullable(),
    /** Uses so far (orders not cancelled before payment, 4l-2). */
    redemptionCount: z.int().min(0),
    used: z.boolean().meta({
      description:
        'Whether any order ever took this code, also one cancelled since. Then its value cannot change and it cannot be deleted.',
    }),
    active: z.boolean(),
    note: z.string().nullable(),
    version: versionSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminDiscountCode' });

export type AdminDiscountCode = z.infer<typeof adminDiscountCodeSchema>;

export const adminDiscountCodeListSchema = paginatedSchema(adminDiscountCodeSchema).meta({
  id: 'AdminDiscountCodeList',
});

export type AdminDiscountCodeList = z.infer<typeof adminDiscountCodeListSchema>;

/** `GET /admin/discount-codes`: newest first; `q` matches part of the code. */
export const adminDiscountCodeListQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(32).optional(),
  /** `true` or `false`: only active or only inactive codes. */
  active: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export type AdminDiscountCodeListQuery = z.infer<typeof adminDiscountCodeListQuerySchema>;

export const createDiscountCodeRequestSchema = z
  .strictObject({
    code: discountCodeTextSchema,
    value: discountValueSchema,
    minOrderAmount: rulesShape.minOrderAmount.default(0),
    startsAt: rulesShape.startsAt.default(null),
    endsAt: rulesShape.endsAt.default(null),
    maxRedemptions: rulesShape.maxRedemptions.default(null),
    active: rulesShape.active.default(true),
    note: rulesShape.note.default(null),
  })
  .refine(validWindow, windowIssue)
  .meta({ id: 'CreateDiscountCodeRequest' });

export type CreateDiscountCodeRequest = z.infer<typeof createDiscountCodeRequestSchema>;

/**
 * Only the fields to change, plus the version they are based on. `value` can change only before
 * the first order that took the code (409 `discount_code_used`); the code itself never changes.
 */
export const updateDiscountCodeRequestSchema = z
  .strictObject({
    version: versionSchema,
    value: discountValueSchema.optional(),
    minOrderAmount: rulesShape.minOrderAmount.optional(),
    startsAt: rulesShape.startsAt.optional(),
    endsAt: rulesShape.endsAt.optional(),
    maxRedemptions: rulesShape.maxRedemptions.optional(),
    active: rulesShape.active.optional(),
    note: rulesShape.note.optional(),
  })
  .refine(validWindow, windowIssue)
  .meta({ id: 'UpdateDiscountCodeRequest' });

export type UpdateDiscountCodeRequest = z.infer<typeof updateDiscountCodeRequestSchema>;

/**
 * `POST /store/discount-codes/check` (#293): what a code would take off the current cart. It
 * takes no email or phone: they could be anyone's, and the answer would tell whether that person
 * used the code (#423 M2).
 */
export const discountCheckRequestSchema = z
  .strictObject({ code: discountCodeTextSchema })
  .meta({ id: 'DiscountCheckRequest' });

export type DiscountCheckRequest = z.infer<typeof discountCheckRequestSchema>;

/** The code applies: the amounts to show before checkout. */
export const discountCheckSchema = z
  .object({
    code: z.string(),
    subtotal: moneySchema,
    discount: moneySchema,
    /** What checkout's `expectedTotal` must be (with no shipping charge). */
    total: moneySchema,
  })
  .meta({ id: 'DiscountCheck' });

export type DiscountCheck = z.infer<typeof discountCheckSchema>;
