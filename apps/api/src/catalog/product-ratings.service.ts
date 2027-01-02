import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import type { Transaction } from '../database/drizzle.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { writeCatalogChanged } from './catalog.events.js';
import { productRatings } from './catalog.schema.js';

/**
 * The stars beside a product in the catalog (ADR 0059). The feedback module works them out from its
 * reviews; they are kept here, so that a list of products reads only the catalog's own tables.
 */
@Injectable()
export class ProductRatings {
  constructor(@Inject(OutboxService) private readonly outbox: OutboxService) {}

  /**
   * Keeps what `read` counts. It runs under a lock on the product's stars, so that of two reviews
   * allowed at once the second counts the first.
   */
  async set(
    productId: string,
    read: () => Promise<{ count: number; sum: number }>,
    tx: Transaction,
  ): Promise<void> {
    await tx
      .insert(productRatings)
      .values({ productId, count: 0, sum: 0 })
      .onConflictDoUpdate({ target: productRatings.productId, set: { updatedAt: sql`now()` } });
    await tx
      .update(productRatings)
      .set(await read())
      .where(eq(productRatings.productId, productId));
    await this.changed(productId, tx);
  }

  /** The product's page shows something else now. */
  async changed(productId: string, tx: Transaction): Promise<void> {
    await writeCatalogChanged(this.outbox, 'product', productId, tx);
  }
}

/** Rounded to one decimal, as it is shown. */
export function averageRating(sum: number, count: number): number {
  return Math.round((sum * 10) / count) / 10;
}
