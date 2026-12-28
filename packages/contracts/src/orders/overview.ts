import { z } from 'zod';

import { moneySchema, variantAttributesSchema } from '../catalog/catalog.js';
import { measureSchema, STEPS_PER_METRE } from '../catalog/measure.js';

/** Fabric on sale with less than this left, in 10 cm steps, is running out (#493): 3 metres. */
export const LOW_FABRIC_QUANTITY = 3 * STEPS_PER_METRE;

/** How many variants each stock list of the overview names; `count` has them all. */
export const OVERVIEW_STOCK_ITEMS = 20;

const countSchema = z.int().min(0);

const overviewVariantSchema = z
  .object({
    productId: z.uuid(),
    /** Ukrainian. */
    productName: z.string(),
    sku: z.string(),
    attributes: variantAttributesSchema,
    measure: measureSchema,
    /** What can still be ordered: pieces, or 10 cm steps of fabric. */
    available: countSchema,
    /** How many people want an email when it is back (#751). */
    waiting: countSchema,
  })
  .meta({ id: 'OverviewVariant' });

export type OverviewVariant = z.infer<typeof overviewVariantSchema>;

const overviewStockSchema = z
  .object({ count: countSchema, items: z.array(overviewVariantSchema).max(OVERVIEW_STOCK_ITEMS) })
  .meta({ id: 'OverviewStock' });

/** Orders of one Kyiv day or period that count as sales (#493). */
export const salesSchema = z
  .object({
    orders: countSchema,
    /** What the goods cost after discounts, without delivery. */
    amount: moneySchema,
  })
  .meta({
    id: 'Sales',
    description:
      'Card orders once paid and cash-on-delivery orders once accepted, on the Kyiv day they were placed. Cancelled, returned and refunded orders do not count; one given back after its return period still does (ADR 0022).',
  });

export type Sales = z.infer<typeof salesSchema>;

/** `GET /admin/overview`: what needs a person. Each order count has a filter of the same meaning. */
export const adminOverviewSchema = z
  .object({
    orders: z.object({
      /** Paid by card, nobody packs them yet: `status=paid`. */
      paid: countSchema,
      /** Cash on delivery, nobody packs them yet: `status=confirmed`. */
      confirmed: countSchema,
    }),
    /** `waybill=none`, `ready` and `attention`. */
    waybills: z.object({ none: countSchema, ready: countSchema, attention: countSchema }),
    /** `problem=…`. */
    problems: z.object({
      refunded_outside: countSchema,
      transfer_due: countSchema,
      refund_refused: countSchema,
      refund_unconfirmed: countSchema,
      excess_payment: countSchema,
      receipt_failed: countSchema,
    }),
    /** Variants on sale: fabric with less than 3 metres left, and what nobody can order now. */
    stock: z.object({ low: overviewStockSchema, soldOut: overviewStockSchema }),
    /** Today's sales in Kyiv; null without `reports:read`. */
    today: salesSchema.nullable(),
  })
  .meta({ id: 'AdminOverview' });

export type AdminOverview = z.infer<typeof adminOverviewSchema>;
