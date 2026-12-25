import { z } from 'zod';

import { versionSchema } from '../catalog/admin-categories.js';

/** On hand, reserved by orders not yet shipped, and what can still be sold. */
export const stockSchema = z
  .object({
    onHand: z.int().min(0),
    reserved: z.int().min(0),
    /** `onHand - reserved`. */
    available: z.int().min(0),
    /** Raised by every change of the stock: a count is based on it. */
    version: versionSchema,
  })
  .meta({ id: 'Stock', description: 'In pieces, or in steps of 10 cm of fabric: 500 is 50 m.' });

export type Stock = z.infer<typeof stockSchema>;

export const variantStockSchema = stockSchema.extend({ variantId: z.uuid() }).meta({
  id: 'VariantStock',
  description: 'In pieces, or in steps of 10 cm of fabric: 500 is 50 m.',
});

export type VariantStock = z.infer<typeof variantStockSchema>;

/** Why staff changed a count (#77). Recorded in the audit log. */
export const STOCK_CHANGE_REASONS = ['count', 'received', 'damaged', 'correction'] as const;

export const stockChangeReasonSchema = z.enum(STOCK_CHANGE_REASONS).meta({
  id: 'StockChangeReason',
  description:
    '`count`: a stock count; `received`: goods arrived; `damaged`: written off; `correction`: fixing a mistake.',
});

export type StockChangeReason = z.infer<typeof stockChangeReasonSchema>;

const quantitySchema = z.int().min(0).max(1_000_000_000);

/**
 * Sets how much of a variant is free to sell: what lies on the shelf without the goods of open
 * orders. The shop adds the reserved goods to it itself, so a packed parcel is never counted
 * (#484 W1). `version` is that of the stock the count is based on: if an order, a parcel or a
 * colleague changed the stock meanwhile, even back to the same numbers, the request is refused
 * with 409 `stock_changed`.
 */
export const setStockRequestSchema = z
  .strictObject({
    available: quantitySchema.meta({
      description:
        'Goods on the shelf without those of open orders. On hand becomes this plus what is reserved. Pieces, or steps of 10 cm of fabric: 500 is 50 m.',
    }),
    version: versionSchema,
    reason: stockChangeReasonSchema,
  })
  .meta({ id: 'SetStockRequest' });

export type SetStockRequest = z.infer<typeof setStockRequestSchema>;
