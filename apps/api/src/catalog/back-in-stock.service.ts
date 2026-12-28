import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { LOW_FABRIC_QUANTITY } from '@shop/contracts';
import type { BackInStockRequest, Locale, VariantAttributes } from '@shop/contracts';
import { and, count, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import type { TokenSealer } from '../platform/sealed-token.js';
import { backInStock } from './catalog.events.js';
import { backInStockRequests, categories, products, productVariants } from './catalog.schema.js';
import { resolveText } from './store-catalog.service.js';

/** Seals the address into the email's "no more of these" link. */
export const BACK_IN_STOCK_SEALER = Symbol('BACK_IN_STOCK_SEALER');

/** How long a variant has to stay available before anybody is told (#751, A2). */
export const BACK_IN_STOCK_WAIT_MS = 10 * 60 * 1000;

/** How long an address waits for a variant (#751, A4); the privacy policy says it too. */
export const BACK_IN_STOCK_RETENTION_MONTHS = 6;

const STOP_CONTEXT = 'back-in-stock-stop';

/** What the email says. */
export interface BackInStockNotice {
  readonly email: string;
  readonly locale: Locale;
  readonly productName: string;
  readonly attributes: VariantAttributes;
  readonly productSlug: string;
  readonly variantId: string;
}

function notOnSale(): ProblemException {
  return new ProblemException(HttpStatus.NOT_FOUND, { detail: 'No such variant on sale.' });
}

/** Who waits for which sold-out variant, and who can be told now (#751, ADR 0055). */
@Injectable()
export class BackInStockService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(BACK_IN_STOCK_SEALER) private readonly sealer: TokenSealer,
  ) {}

  /** Asking again gives the same answer, so nobody can find out who waits already. */
  async ask({ variantId, email, locale }: BackInStockRequest): Promise<void> {
    const [variant] = await this.variantOnSale(variantId);
    if (variant === undefined) throw notOnSale();
    const stock = await this.inventory.stockFor([variantId]);
    if ((stock.get(variantId)?.available ?? 0) >= variant.minQuantity) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'in_stock',
        detail: 'This can be ordered now.',
      });
    }
    await this.db.transaction(async (tx) => {
      // A new row, not the old one kept: its six months start again, and an email still on its way
      // for the old one finds nothing to send.
      await tx
        .delete(backInStockRequests)
        .where(
          and(eq(backInStockRequests.variantId, variantId), eq(backInStockRequests.email, email)),
        );
      // Two clicks at once: the other one's row does.
      await tx
        .insert(backInStockRequests)
        .values({ variantId, email, locale })
        .onConflictDoNothing();
    });
  }

  /** How many people wait for each of these variants; one nobody waits for is absent. */
  async waitingFor(
    variantIds: readonly string[],
    executor: DbExecutor = this.db,
  ): Promise<ReadonlyMap<string, number>> {
    if (variantIds.length === 0) return new Map();
    const rows = await executor
      .select({ variantId: backInStockRequests.variantId, people: count() })
      .from(backInStockRequests)
      .where(
        and(
          inArray(backInStockRequests.variantId, [...variantIds]),
          isNull(backInStockRequests.notifiedAt),
        ),
      )
      .groupBy(backInStockRequests.variantId);
    return new Map(rows.map(({ variantId, people }) => [variantId, people]));
  }

  /**
   * Notes since when each waited-for variant is available, and forgets it for one that sold out
   * again: a cancelled order's goods are often bought within minutes (#751, A2).
   */
  async updateAvailability(): Promise<void> {
    await this.db.execute(sql`
      UPDATE back_in_stock_requests r
      SET back_since = CASE WHEN waited.available THEN now() END, updated_at = now()
      FROM (
        SELECT w.id, coalesce(${this.isBack()}, false) AS available
        FROM back_in_stock_requests w
        JOIN product_variants v ON v.id = w.variant_id
        JOIN products p ON p.id = v.product_id
        JOIN categories c ON c.id = p.category_id
        LEFT JOIN (${this.inventory.availableQuantities()}) stock ON stock.variant_id = v.id
        WHERE w.notified_at IS NULL
      ) waited
      WHERE r.id = waited.id AND (r.back_since IS NOT NULL) <> waited.available
    `);
  }

  /**
   * Writes an event for up to `limit` people whose variant has been available for
   * `BACK_IN_STOCK_WAIT_MS`; returns how many. Two workers never take the same person.
   */
  async notifyNext(limit: number): Promise<number> {
    return this.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: backInStockRequests.id })
        .from(backInStockRequests)
        .where(
          and(
            isNull(backInStockRequests.notifiedAt),
            sql`${backInStockRequests.backSince} <= now() - ${BACK_IN_STOCK_WAIT_MS} * interval '1 millisecond'`,
          ),
        )
        .orderBy(backInStockRequests.id)
        .limit(limit)
        .for('update', { skipLocked: true });
      if (due.length === 0) return 0;
      await tx
        .update(backInStockRequests)
        .set({ notifiedAt: sql`now()` })
        .where(
          inArray(
            backInStockRequests.id,
            due.map(({ id }) => id),
          ),
        );
      for (const { id } of due) {
        await this.outbox.write(
          backInStock,
          { aggregateType: 'back_in_stock_request', aggregateId: id, payload: { requestId: id } },
          tx,
        );
      }
      return due.length;
    });
  }

  /**
   * What to write to this person, or undefined when there is nothing to say: the request is gone,
   * or the variant sold out before the email went out. Then the person goes on waiting.
   */
  async noticeFor(requestId: string): Promise<BackInStockNotice | undefined> {
    const [row] = await this.db
      .select({
        email: backInStockRequests.email,
        locale: backInStockRequests.locale,
        name: products.name,
        attributes: productVariants.attributes,
        productSlug: products.slug,
        variantId: productVariants.id,
        available: sql<boolean>`coalesce((
          SELECT ${this.isBack()}
          FROM product_variants v
          JOIN products p ON p.id = v.product_id
          JOIN categories c ON c.id = p.category_id
          JOIN (${this.inventory.availableQuantities()}) stock ON stock.variant_id = v.id
          WHERE v.id = ${backInStockRequests.variantId}
        ), false)`,
      })
      .from(backInStockRequests)
      .innerJoin(productVariants, eq(productVariants.id, backInStockRequests.variantId))
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(eq(backInStockRequests.id, requestId));
    if (row === undefined) return undefined;
    if (!row.available) {
      await this.db
        .update(backInStockRequests)
        .set({ notifiedAt: null, backSince: null })
        .where(eq(backInStockRequests.id, requestId));
      return undefined;
    }
    const { email, locale, name, attributes, productSlug, variantId } = row;
    return {
      email,
      locale,
      productName: resolveText(name, locale),
      attributes,
      productSlug,
      variantId,
    };
  }

  /** Once the email is out (or refused for good), the address has no more use here. */
  async forget(requestId: string): Promise<void> {
    await this.db.delete(backInStockRequests).where(eq(backInStockRequests.id, requestId));
  }

  /** Takes the address off every waiting list. */
  async forgetAddress(email: string, executor: DbExecutor = this.db): Promise<void> {
    await executor.delete(backInStockRequests).where(eq(backInStockRequests.email, email));
  }

  /** The secret part of the link that calls `stop`; it holds the address, unreadable. */
  stopToken(email: string): string {
    return this.sealer.seal(email, STOP_CONTEXT);
  }

  async stop(token: string): Promise<void> {
    const email = this.sealer.open(token, STOP_CONTEXT);
    if (email === undefined) {
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'invalid_stop_token',
        detail: 'This link does not work.',
      });
    }
    await this.forgetAddress(email);
  }

  /**
   * Deletes up to `limit` requests older than `BACK_IN_STOCK_RETENTION_MONTHS`; returns how many.
   * By ID: a UUIDv7 starts with its time, so this needs no index.
   */
  async deleteOld(limit: number): Promise<number> {
    const batch = this.db
      .select({ id: backInStockRequests.id })
      .from(backInStockRequests)
      .where(
        lt(
          backInStockRequests.id,
          sql`uuidv7(make_interval(months => ${-BACK_IN_STOCK_RETENTION_MONTHS}::int))`,
        ),
      )
      .limit(limit);
    const deleted = await this.db
      .delete(backInStockRequests)
      .where(inArray(backInStockRequests.id, batch))
      .returning({ id: backInStockRequests.id });
    return deleted.length;
  }

  private variantOnSale(variantId: string) {
    return this.db
      .select({ minQuantity: productVariants.minQuantity })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(
        and(
          eq(productVariants.id, variantId),
          eq(products.status, 'active'),
          isNull(productVariants.deletedAt),
          isNull(products.deletedAt),
          isNull(categories.deletedAt),
        ),
      );
  }

  /**
   * Worth an email: on sale, and one piece or three metres of fabric left (#751, A1), or its
   * smallest cut when that is longer. Reads `v`, `p`, `c` and `stock`.
   */
  private isBack(): SQL {
    return sql`(
      p.status = 'active' AND p.deleted_at IS NULL AND v.deleted_at IS NULL AND c.deleted_at IS NULL
      AND stock.available >= greatest(
        v.min_quantity,
        CASE v.measure WHEN 'length' THEN ${LOW_FABRIC_QUANTITY}::int ELSE 1 END
      )
    )`;
  }
}
