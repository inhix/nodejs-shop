import { z } from 'zod';

import type { DbExecutor } from '../database/drizzle.js';
import { defineEvent } from '../platform/outbox/outbox-event.js';
import type { OutboxService } from '../platform/outbox/outbox.service.js';

const payloadSchema = z.strictObject({ kind: z.enum(['product', 'category', 'sale']) });

export type CatalogChanged = z.infer<typeof payloadSchema>;

/**
 * Staff changed something customers see of a product (its variants, photos and stock included) or
 * of a category (#643). The aggregate ID says which; what changed is read from the catalog. `sale`: a product's sale
 * was started, changed or ended, which can change the menu too (#752).
 */
export const catalogChanged = defineEvent('catalog.changed', payloadSchema);

/** Somebody who waits for a variant can be told that it is back (#751). No address: only the ID. */
export const backInStock = defineEvent(
  'catalog.back_in_stock',
  z.strictObject({ requestId: z.uuid() }),
);

/** Call in the transaction that makes the change. */
export async function writeCatalogChanged(
  outbox: OutboxService,
  kind: CatalogChanged['kind'],
  id: string,
  executor: DbExecutor,
): Promise<void> {
  await outbox.write(
    catalogChanged,
    { aggregateType: kind === 'sale' ? 'product' : kind, aggregateId: id, payload: { kind } },
    executor,
  );
}
