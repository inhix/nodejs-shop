import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { SetStockRequest, Stock, StockChangeReason, VariantStock } from '@shop/contracts';
import { eq, inArray, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { stockLevels } from './inventory.schema.js';

/** The audit action per reason, so the history reads "stock.received" rather than numbers. */
const AUDIT_ACTIONS: Readonly<Record<StockChangeReason, string>> = {
  count: 'stock.counted',
  received: 'stock.received',
  damaged: 'stock.damaged',
  correction: 'stock.corrected',
};

const NO_STOCK: Stock = { onHand: 0, reserved: 0, available: 0 };

function toStock(row: { onHand: number; reserved: number }): Stock {
  return { onHand: row.onHand, reserved: row.reserved, available: row.onHand - row.reserved };
}

/**
 * Stock, owned by the inventory module (docs/architecture.md). Other modules read and change
 * stock only through this service, never the tables. Every variant has exactly one stock row,
 * created with the variant (#77), so checkout can always lock it.
 */
@Injectable()
export class InventoryService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /**
   * `SELECT variant_id …` of the variants that can be ordered now (on hand above reserved),
   * for other modules to compose into their own queries, e.g. the storefront's "in stock"
   * filter, which must work inside one SQL query to page correctly. The tables stay private
   * to this module: callers get the subquery, never the table names (#80).
   */
  availableVariantIds(): SQL {
    return sql`SELECT ${stockLevels.variantId} FROM ${stockLevels} WHERE ${stockLevels.onHand} > ${stockLevels.reserved}`;
  }

  /** Call in the transaction that creates the variant. Zero on hand. */
  async createStockLevel(variantId: string, executor: DbExecutor): Promise<void> {
    await executor.insert(stockLevels).values({ variantId }).onConflictDoNothing();
  }

  /** Stock for many variants in one query; a variant without a row has none. */
  async stockFor(
    variantIds: readonly string[],
    executor: DbExecutor = this.db,
  ): Promise<ReadonlyMap<string, Stock>> {
    if (variantIds.length === 0) return new Map();
    const rows = await executor
      .select({
        variantId: stockLevels.variantId,
        onHand: stockLevels.onHand,
        reserved: stockLevels.reserved,
      })
      .from(stockLevels)
      .where(inArray(stockLevels.variantId, [...variantIds]));
    const stock = new Map(rows.map((row) => [row.variantId, toStock(row)]));
    return new Map(variantIds.map((id) => [id, stock.get(id) ?? NO_STOCK]));
  }

  /**
   * Sets the on-hand count (#77), compare-and-set: refused when the count is no longer
   * `expectedOnHand` (checkout or someone else changed it) or would fall below what is
   * reserved. The caller has checked the variant exists and passes its transaction.
   */
  async setOnHand(
    variantId: string,
    request: SetStockRequest,
    context: AuditContext,
    tx: Transaction,
  ): Promise<VariantStock> {
    // Every variant gets its row when it is created, and migration 0007 gave older ones theirs.
    // Kept as a guard for a variant inserted some other way (a script, a future code path):
    // one no-op insert on a rare staff action, instead of a 500 (#143).
    await this.createStockLevel(variantId, tx);
    const [current] = await tx
      .select({ onHand: stockLevels.onHand, reserved: stockLevels.reserved })
      .from(stockLevels)
      .where(eq(stockLevels.variantId, variantId))
      .for('update');
    if (current === undefined) throw new Error('Stock row missing right after its upsert');

    if (current.onHand !== request.expectedOnHand) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'stock_changed',
        detail: 'The stock changed since you loaded it. Check the current count and try again.',
        extensions: { currentOnHand: current.onHand, reserved: current.reserved },
      });
    }
    if (request.onHand < current.reserved) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'below_reserved',
        detail: `${String(current.reserved)} units are reserved by orders; on hand cannot be lower.`,
        extensions: { reserved: current.reserved },
      });
    }
    if (request.onHand === current.onHand) return { variantId, ...toStock(current) };

    const [updated] = await tx
      .update(stockLevels)
      .set({ onHand: request.onHand })
      .where(eq(stockLevels.variantId, variantId))
      .returning({ onHand: stockLevels.onHand, reserved: stockLevels.reserved });
    if (updated === undefined) throw new Error('Stock update returned no row');
    await this.audit.record(
      {
        action: AUDIT_ACTIONS[request.reason],
        entityType: 'stock_level',
        entityId: variantId,
        changes: { onHand: { from: current.onHand, to: request.onHand } },
      },
      context,
      tx,
    );
    return { variantId, ...toStock(updated) };
  }
}
