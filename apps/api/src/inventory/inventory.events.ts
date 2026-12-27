import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

const quantitySchema = z.int();

const payloadSchema = z.strictObject({
  /** What could be ordered of each variant before and after: pieces, or steps of 10 cm. */
  variants: z
    .array(z.strictObject({ variantId: z.uuid(), before: quantitySchema, after: quantitySchema }))
    .min(1),
});

export type StockMoved = z.infer<typeof payloadSchema>;

/**
 * An order took goods out of what can be ordered, or gave them back (#643). About the order. A
 * parcel that leaves moves nothing here: its goods were taken when the order was placed. A count
 * by staff is the catalog's `catalog.changed`.
 */
export const stockMoved = defineEvent('stock.moved', payloadSchema);
