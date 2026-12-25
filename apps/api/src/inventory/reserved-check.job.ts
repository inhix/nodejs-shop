import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { inventoryReservations, stockLevels } from './inventory.schema.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Mismatches named in one log line; the count covers them all. */
export const REPORTED_MISMATCHES = 50;

/** A variant whose `reserved` disagrees with its active reservations. */
export interface ReservedMismatch {
  readonly variantId: string;
  readonly reserved: number;
  readonly activeReservations: number;
}

/** Orders asked about per call to the orders module. */
const ORDER_BATCH = 1_000;

/**
 * Checks every night that each variant's `stock_levels.reserved` equals the sum of its active
 * reservations (inventory.schema.ts; #179), and that no order that has ended still holds an
 * active reservation (#198 L18): the first check cannot see that one, as both sides agree.
 * No CHECK can compare rows, so this is the safety net for a bug in reserve, release or consume. A mismatch is logged as an error for staff and
 * changed nowhere (#179, decision 3): correcting it would hide the bug, and the right number
 * depends on what went wrong. Read-only, so a repeat run is harmless.
 */
@Injectable()
export class ReservedCheckJob implements JobHandler<Record<string, never>> {
  readonly queue = 'inventory';
  readonly name = 'inventory.check_reserved';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(ReservedCheckJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly orders: OrdersService,
  ) {}

  async handle(): Promise<void> {
    const mismatches = await this.mismatches();
    if (mismatches.length > 0) {
      this.logger.error(
        { count: mismatches.length, variants: mismatches.slice(0, REPORTED_MISMATCHES) },
        'Reserved stock disagrees with active reservations',
      );
    }
    const ended = await this.endedOrdersHoldingStock();
    if (ended.length > 0) {
      this.logger.error(
        { count: ended.length, orders: ended.slice(0, REPORTED_MISMATCHES) },
        'Ended orders still hold active reservations',
      );
    }
  }

  /** Orders that have ended (completed, cancelled, refunded, returned) yet hold stock. */
  async endedOrdersHoldingStock(): Promise<string[]> {
    const holding = await this.ordersHoldingStock();
    const ended: string[] = [];
    for (let start = 0; start < holding.length; start += ORDER_BATCH) {
      ended.push(...(await this.orders.endedOrderIds(holding.slice(start, start + ORDER_BATCH))));
    }
    if (ended.length === 0) return [];
    // An order that ended between the two reads released its stock in the same transaction, so a
    // healthy one is no longer among these (#484 W4).
    const still = new Set(await this.ordersHoldingStock());
    return ended.filter((id) => still.has(id));
  }

  private async ordersHoldingStock(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ orderId: inventoryReservations.orderId })
      .from(inventoryReservations)
      .where(eq(inventoryReservations.status, 'active'))
      .orderBy(inventoryReservations.orderId);
    return rows.map((row) => row.orderId);
  }

  /** One read-only query: every stock row with its active reservations summed. */
  async mismatches(): Promise<ReservedMismatch[]> {
    const active = sql<number>`coalesce(sum(${inventoryReservations.quantity}), 0)::int`;
    return this.db
      .select({
        variantId: stockLevels.variantId,
        reserved: stockLevels.reserved,
        activeReservations: active,
      })
      .from(stockLevels)
      .leftJoin(
        inventoryReservations,
        and(
          eq(inventoryReservations.variantId, stockLevels.variantId),
          eq(inventoryReservations.status, 'active'),
        ),
      )
      .groupBy(stockLevels.variantId, stockLevels.reserved)
      .having(sql`${stockLevels.reserved} <> ${active}`)
      .orderBy(stockLevels.variantId);
  }
}
