import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { SetStockRequest, Stock, StockChangeReason, VariantStock } from '@shop/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { stockMoved } from './inventory.events.js';
import type { StockMoved } from './inventory.events.js';
import { inventoryReservations, stockLevels } from './inventory.schema.js';

/** The audit action per reason, so the history reads "stock.received" rather than numbers. */
const AUDIT_ACTIONS: Readonly<Record<StockChangeReason, string>> = {
  count: 'stock.counted',
  received: 'stock.received',
  damaged: 'stock.damaged',
  correction: 'stock.corrected',
};

/** Stock of a variant without a row: as `createStockLevel` would create it. */
export const NO_STOCK: Stock = { onHand: 0, reserved: 0, available: 0, version: 1 };

/** What a `Stock` is made of. */
const STOCK_COLUMNS = {
  onHand: stockLevels.onHand,
  reserved: stockLevels.reserved,
  version: stockLevels.version,
};

/** One variant and how many of it an order needs. */
export interface ReservationLine {
  readonly variantId: string;
  readonly quantity: number;
}

/**
 * Thrown by `reserve` when any variant has fewer available than requested; nothing was
 * reserved. Names the short variants only, never how many are left (#80). Checkout answers
 * 409 `insufficient_stock` with it.
 */
export class InsufficientStockError extends Error {
  constructor(readonly variantIds: readonly string[]) {
    super('Not enough stock for some of the variants');
    this.name = 'InsufficientStockError';
  }
}

function toStock({ onHand, reserved, version }: Omit<Stock, 'available'>): Stock {
  return { onHand, reserved, available: onHand - reserved, version };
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
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /**
   * `SELECT variant_id, available …`: how much of each variant can be ordered now (on hand above
   * reserved), for other modules to compose into their own queries, e.g. the storefront's "in
   * stock" filter, which must work inside one SQL query to page correctly, and which compares
   * `available` with a fabric's minimum cut (ADR 0032). The tables stay private to this module:
   * callers get the subquery, never the table names (#80).
   */
  availableQuantities(): SQL {
    return sql`SELECT ${stockLevels.variantId} AS variant_id, ${stockLevels.onHand} - ${stockLevels.reserved} AS available FROM ${stockLevels}`;
  }

  /**
   * Variants with less than `quantity` left to order, the emptiest first, and among equals the
   * latest change first (#493). On sale or not: the catalog knows that.
   */
  async variantsBelow(quantity: number): Promise<{ variantId: string; available: number }[]> {
    const available = sql<number>`${stockLevels.onHand} - ${stockLevels.reserved}`;
    return this.db
      .select({ variantId: stockLevels.variantId, available })
      .from(stockLevels)
      .where(sql`${available} < ${quantity}`)
      .orderBy(available, desc(stockLevels.updatedAt), desc(stockLevels.variantId));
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
      .select({ variantId: stockLevels.variantId, ...STOCK_COLUMNS })
      .from(stockLevels)
      .where(inArray(stockLevels.variantId, [...variantIds]));
    const stock = new Map(rows.map((row) => [row.variantId, toStock(row)]));
    return new Map(variantIds.map((id) => [id, stock.get(id) ?? NO_STOCK]));
  }

  /**
   * Reserves stock for an order, all or nothing (#163). Locks the variants' stock rows
   * `FOR UPDATE` in variant-ID order, so two checkouts sharing variants wait for each other
   * instead of deadlocking, then checks every line against what is available now. Lines for
   * the same variant are added up. Call once per order, in the transaction that creates it.
   *
   * @throws InsufficientStockError when any variant is short; nothing is reserved.
   */
  async reserve(
    orderId: string,
    lines: readonly ReservationLine[],
    tx: Transaction,
  ): Promise<void> {
    const wanted = new Map<string, number>();
    for (const line of lines) {
      if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
        throw new Error(
          `Reservation quantity must be a positive integer: ${String(line.quantity)}`,
        );
      }
      wanted.set(line.variantId, (wanted.get(line.variantId) ?? 0) + line.quantity);
    }
    if (wanted.size === 0) throw new Error('Nothing to reserve');
    const existing = await tx
      .select({ id: inventoryReservations.id })
      .from(inventoryReservations)
      .where(eq(inventoryReservations.orderId, orderId))
      .limit(1);
    if (existing.length > 0) throw new Error(`Order ${orderId} already has reservations`);

    const variantIds = [...wanted.keys()].sort();
    const stock = await this.lockStock(variantIds, tx);
    const short = variantIds.filter((variantId) => {
      const row = stock.get(variantId);
      return row === undefined || row.onHand - row.reserved < (wanted.get(variantId) ?? 0);
    });
    if (short.length > 0) throw new InsufficientStockError(short);

    await tx.insert(inventoryReservations).values(
      variantIds.map((variantId) => ({
        orderId,
        variantId,
        quantity: wanted.get(variantId) ?? 0,
      })),
    );
    for (const variantId of variantIds) {
      await tx
        .update(stockLevels)
        .set({ reserved: sql`${stockLevels.reserved} + ${wanted.get(variantId) ?? 0}` })
        .where(eq(stockLevels.variantId, variantId));
    }
    const taken = variantIds.map((variantId) => ({
      variantId,
      quantity: -(wanted.get(variantId) ?? 0),
    }));
    await this.writeMoved(orderId, taken, stock, tx);
  }

  /**
   * Gives an order's stock back (#163): its active reservations become `released` and
   * `reserved` goes down. For a cancelled or expired order. Idempotent: an order with nothing
   * active is left alone. Returns how many reservations it released.
   */
  async release(orderId: string, tx: Transaction): Promise<number> {
    return this.settle(orderId, 'released', tx);
  }

  /**
   * Takes an order's goods out of stock when the parcel leaves (#163, Phase 4): active
   * reservations become `consumed`, and both `on_hand` and `reserved` go down. Idempotent.
   * Returns how many reservations it consumed.
   */
  async consume(orderId: string, tx: Transaction): Promise<number> {
    return this.settle(orderId, 'consumed', tx);
  }

  private async settle(
    orderId: string,
    outcome: 'released' | 'consumed',
    tx: Transaction,
  ): Promise<number> {
    // Locked so two releases of one order (a cancel racing the expiry job) settle it once.
    const active = await tx
      .select({
        id: inventoryReservations.id,
        variantId: inventoryReservations.variantId,
        quantity: inventoryReservations.quantity,
      })
      .from(inventoryReservations)
      .where(
        and(eq(inventoryReservations.orderId, orderId), eq(inventoryReservations.status, 'active')),
      )
      .orderBy(asc(inventoryReservations.variantId))
      .for('update');
    if (active.length === 0) return 0;

    const stock = await this.lockStock(
      active.map((reservation) => reservation.variantId),
      tx,
    );
    await tx
      .update(inventoryReservations)
      .set({ status: outcome })
      .where(
        inArray(
          inventoryReservations.id,
          active.map((reservation) => reservation.id),
        ),
      );
    for (const { variantId, quantity } of active) {
      await tx
        .update(stockLevels)
        .set(
          outcome === 'consumed'
            ? {
                onHand: sql`${stockLevels.onHand} - ${quantity}`,
                reserved: sql`${stockLevels.reserved} - ${quantity}`,
              }
            : { reserved: sql`${stockLevels.reserved} - ${quantity}` },
        )
        .where(eq(stockLevels.variantId, variantId));
    }
    // Consumed goods could not be ordered before either.
    if (outcome === 'released') await this.writeMoved(orderId, active, stock, tx);
    return active.length;
  }

  /** `stock` is what was read under the lock, before the change. */
  private async writeMoved(
    orderId: string,
    changes: readonly ReservationLine[],
    stock: ReadonlyMap<string, Pick<Stock, 'onHand' | 'reserved'>>,
    tx: Transaction,
  ): Promise<void> {
    const variants: StockMoved['variants'] = changes.map(({ variantId, quantity }) => {
      const { onHand, reserved } = stock.get(variantId) ?? NO_STOCK;
      const before = onHand - reserved;
      return { variantId, before, after: before + quantity };
    });
    await this.outbox.write(
      stockMoved,
      { aggregateType: 'order', aggregateId: orderId, payload: { variants } },
      tx,
    );
  }

  /** Locks the stock rows in variant-ID order (the one order every caller uses: no deadlocks). */
  private async lockStock(variantIds: readonly string[], tx: Transaction) {
    const rows = await tx
      .select({
        variantId: stockLevels.variantId,
        onHand: stockLevels.onHand,
        reserved: stockLevels.reserved,
      })
      .from(stockLevels)
      .where(inArray(stockLevels.variantId, [...variantIds]))
      .orderBy(asc(stockLevels.variantId))
      .for('update');
    return new Map(rows.map((row) => [row.variantId, row]));
  }

  /**
   * Sets what is free to sell to a staff member's count (#77). The goods of open orders are not in
   * that count, packed or not, so they are added here, under the row lock: a parcel that leaves
   * later takes off only its own goods (#484 W1).
   *
   * Refused when the row's version is no longer the one the count is based on: any change since
   * then may have moved goods while they were counted, even when the numbers are the same again
   * (an order placed and cancelled). The caller has checked the variant exists and passes its
   * transaction.
   */
  async setAvailable(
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
      .select(STOCK_COLUMNS)
      .from(stockLevels)
      .where(eq(stockLevels.variantId, variantId))
      .for('update');
    if (current === undefined) throw new Error('Stock row missing right after its upsert');

    if (current.version !== request.version) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'stock_changed',
        detail: 'The stock changed since you loaded it. Check your count against it and try again.',
        extensions: { currentVersion: current.version },
      });
    }
    const before = toStock(current);
    if (request.available === before.available) return { variantId, ...before };

    const [updated] = await tx
      .update(stockLevels)
      .set({ onHand: request.available + current.reserved })
      .where(eq(stockLevels.variantId, variantId))
      .returning(STOCK_COLUMNS);
    if (updated === undefined) throw new Error('Stock update returned no row');
    const after = toStock(updated);
    await this.audit.record(
      {
        action: AUDIT_ACTIONS[request.reason],
        entityType: 'stock_level',
        entityId: variantId,
        changes: {
          available: { from: before.available, to: after.available },
          onHand: { from: before.onHand, to: after.onHand },
        },
      },
      context,
      tx,
    );
    return { variantId, ...after };
  }
}
