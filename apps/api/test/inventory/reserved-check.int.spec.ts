import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { ReservedCheckJob } from '../../src/inventory/reserved-check.job.js';
import { AuditService } from '../../src/platform/audit/audit.service.js';
import { hashSecretToken, newSecretToken } from '../../src/platform/secret-token.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('nightly reserved-stock check (real Postgres)', () => {
  let database: MigratedDatabase;
  let inventory: InventoryService;
  let job: ReservedCheckJob;
  let categoryId: string;

  beforeAll(async () => {
    database = await createTestDatabase();
    inventory = new InventoryService(
      database.db,
      new AuditService(database.db),
      new OutboxService(database.db),
    );
    job = new ReservedCheckJob(
      database.db,
      new OrdersService(database.db, new OutboxService(database.db)),
    );
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning({ id: categories.id });
    categoryId = category?.id ?? '';
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // Each test checks the whole table: start from consistent stock.
    await database.db.execute(
      "UPDATE stock_levels SET reserved = (SELECT coalesce(sum(quantity), 0) FROM inventory_reservations r WHERE r.variant_id = stock_levels.variant_id AND r.status = 'active')",
    );
  });

  afterAll(async () => {
    await database.stop();
  });

  async function variant(onHand: number): Promise<string> {
    const [product] = await database.db
      .insert(products)
      .values({ categoryId, slug: `p-${randomUUID()}`, name: { uk: 'Кеди' } })
      .returning({ id: products.id });
    const [row] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: 1_000 })
      .returning({ id: productVariants.id });
    const variantId = row?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId, onHand });
    return variantId;
  }

  /** An order holding `quantity` of the variant through the real reserve path. */
  async function reserved(variantId: string, quantity: number): Promise<string> {
    const [order] = await database.db
      .insert(orders)
      .values({
        paymentMethod: 'cod',
        // A guest order: the database requires its token.
        accessTokenHash: hashSecretToken(newSecretToken()),
        status: 'confirmed',
        customerEmail: 'olena@example.com',
        customerPhone: '+380501234567',
        customerLastName: 'Коваль',
        customerFirstName: 'Олена',
        locale: 'uk',
        subtotalAmount: 1_000,
        discountAmount: 0,
        shippingAmount: 0,
        totalAmount: 1_000,
      })
      .returning({ id: orders.id });
    const orderId = order?.id ?? '';
    await database.db.transaction((tx) =>
      inventory.reserve(orderId, [{ variantId, quantity }], tx),
    );
    return orderId;
  }

  it('finds nothing wrong after reserving, releasing and consuming', async () => {
    const variantId = await variant(10);
    await reserved(variantId, 2);
    const released = await reserved(variantId, 3);
    const consumed = await reserved(variantId, 1);
    await database.db.transaction((tx) => inventory.release(released, tx));
    await database.db.transaction((tx) => inventory.consume(consumed, tx));
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await job.handle();

    expect(await job.mismatches()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it('logs every variant whose reserved count drifted, and changes nothing', async () => {
    const drifted = await variant(10);
    const orphaned = await variant(10);
    await reserved(drifted, 2);
    // Stand-ins for a bug: one count too high, one with no reservations behind it.
    await database.db
      .update(stockLevels)
      .set({ reserved: 5 })
      .where(eq(stockLevels.variantId, drifted));
    await database.db
      .update(stockLevels)
      .set({ reserved: 1 })
      .where(eq(stockLevels.variantId, orphaned));
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await job.handle();

    const expected = [
      { variantId: drifted, reserved: 5, activeReservations: 2 },
      { variantId: orphaned, reserved: 1, activeReservations: 0 },
    ].sort((a, b) => a.variantId.localeCompare(b.variantId));
    expect(error).toHaveBeenCalledWith(
      { count: 2, variants: expected },
      'Reserved stock disagrees with active reservations',
    );
    const [row] = await database.db
      .select({ reserved: stockLevels.reserved })
      .from(stockLevels)
      .where(eq(stockLevels.variantId, drifted));
    expect(row?.reserved).toBe(5);
  });

  it('logs orders that ended but still hold stock, which the counts cannot show (#198 L18)', async () => {
    const variantId = await variant(10);
    const stuck = await reserved(variantId, 2);
    const released = await reserved(variantId, 1);
    await reserved(variantId, 1); // an order still open: holding stock is right
    await database.db.transaction((tx) => inventory.release(released, tx));
    // Stand-in for a bug in a Phase 4 path: the order ends and its stock is never released.
    for (const [orderId, status] of [
      [stuck, 'cancelled'],
      [released, 'cancelled'],
    ] as const) {
      await database.db.update(orders).set({ status }).where(eq(orders.id, orderId));
    }
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await job.handle();

    // Both sides agree (2 + 1 reserved, 2 + 1 active), so only the new check sees it.
    expect(await job.mismatches()).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      { count: 1, orders: [stuck] },
      'Ended orders still hold active reservations',
    );
  });

  it('does not report an order cancelled while the check runs (#484 W4)', async () => {
    const orderId = await reserved(await variant(10), 2);
    const service = new OrdersService(database.db, new OutboxService(database.db));
    const ask = service.endedOrderIds.bind(service);
    // After the check read its reservation, before it asks which orders have ended.
    vi.spyOn(service, 'endedOrderIds').mockImplementationOnce(async (ids) => {
      await database.db.transaction(async (tx) => {
        await tx.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, orderId));
        await inventory.release(orderId, tx);
      });
      return ask(ids);
    });

    const check = new ReservedCheckJob(database.db, service);
    expect(await check.endedOrdersHoldingStock()).not.toContain(orderId);
  });
});
