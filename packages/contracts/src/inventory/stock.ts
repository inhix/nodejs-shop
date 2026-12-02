import { z } from 'zod';

/** On hand, reserved by orders not yet shipped, and what can still be sold. */
export const stockSchema = z
  .object({
    onHand: z.int().min(0),
    reserved: z.int().min(0),
    /** `onHand - reserved`. */
    available: z.int().min(0),
  })
  .meta({ id: 'Stock' });

export type Stock = z.infer<typeof stockSchema>;

export const variantStockSchema = stockSchema
  .extend({ variantId: z.uuid() })
  .meta({ id: 'VariantStock' });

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
 * Sets the on-hand count. `expectedOnHand` is the count the change is based on: if checkout
 * or someone else changed it meanwhile, the request is refused with 409 `stock_changed`.
 */
export const setStockRequestSchema = z
  .strictObject({
    onHand: quantitySchema,
    expectedOnHand: quantitySchema,
    reason: stockChangeReasonSchema,
  })
  .meta({ id: 'SetStockRequest' });

export type SetStockRequest = z.infer<typeof setStockRequestSchema>;
