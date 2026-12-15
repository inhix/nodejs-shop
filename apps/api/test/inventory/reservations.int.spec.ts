import { randomUUID } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { InsufficientStockError, InventoryService } from '../../src/inventory/inventory.service.js';
import type { ReservationLine } from '../../src/inventory/inventory.service.js';
import { inventoryReservations, stockLevels } from '../../src/inventory/inventory.schema.js';
import { orders } from '../../src/orders/orders.schema.js';
import { AuditService } from '../../src/platform/audit/audit.service.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import { LOCK_NOT_AVAILABLE, rejection, startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('stock reservations (real Postgres)', () => {
  let database: MigratedDatabase;
  let inventory: InventoryService;
  let counter = 0;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    inventory = new InventoryService(database.db, new AuditService(database.db));
  });

  afterAll(async () => {
    await database.stop();
  });

  /** A variant with `onHand` units in stock. */
  async function stocked(onHand: number): Promise<string> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: unique('cat'), name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: unique('product'), name: { uk: 'Кросівки' } })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: unique('SKU'), priceAmount: 125_000 })
      .returning();
    const variantId = variant?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId, onHand });
    return variantId;
  }

  /** A COD order (no payment deadline needed), for reservations to point at. */
  async function order(): Promise<string> {
    const [row] = await database.db
      .insert(orders)
      .values({
        status: 'confirmed',
        paymentMethod: 'cod',
        customerEmail: 'olena@example.com',
        customerPhone: '+380501234567',
        customerLastName: 'Коваль',
        customerFirstName: 'Олена',
        subtotalAmount: 125_000,
        totalAmount: 125_000,
        // A guest order: it carries its own token hash (#165).
        accessTokenHash: randomUUID(),
      })
      .returning({ id: orders.id });
    return row?.id ?? '';
  }

  async function stockOf(variantId: string) {
    const [row] = await database.db
      .select({ onHand: stockLevels.onHand, reserved: stockLevels.reserved })
      .from(stockLevels)
      .where(eq(stockLevels.variantId, variantId));
    return row;
  }

  const reserve = (orderId: string, lines: ReservationLine[]) =>
    database.db.transaction((tx) => inventory.reserve(orderId, lines, tx));
  const release = (orderId: string) =>
    database.db.transaction((tx) => inventory.release(orderId, tx));
  const consume = (orderId: string) =>
    database.db.transaction((tx) => inventory.consume(orderId, tx));

  /** For every variant: `reserved` minus the sum of its active reservations. All zero = in step. */
  async function drift(): Promise<number[]> {
    const result = await database.db.execute(sql`
      SELECT s.reserved - COALESCE(SUM(r.quantity) FILTER (WHERE r.status = 'active'), 0) AS drift
      FROM stock_levels s LEFT JOIN inventory_reservations r ON r.variant_id = s.variant_id
      GROUP BY s.variant_id, s.reserved`);
    return result.rows.map((row) => Number((row as { drift: unknown }).drift));
  }

  it('reserves every line and raises reserved, adding up repeated variants', async () => {
    const a = await stocked(5);
    const b = await stocked(5);
    const orderId = await order();

    await reserve(orderId, [
      { variantId: a, quantity: 2 },
      { variantId: b, quantity: 1 },
      { variantId: a, quantity: 1 },
    ]);

    expect(await stockOf(a)).toEqual({ onHand: 5, reserved: 3 });
    expect(await stockOf(b)).toEqual({ onHand: 5, reserved: 1 });
    const rows = await database.db
      .select({
        variantId: inventoryReservations.variantId,
        quantity: inventoryReservations.quantity,
      })
      .from(inventoryReservations)
      .where(eq(inventoryReservations.orderId, orderId));
    expect(rows.sort((x, y) => x.variantId.localeCompare(y.variantId))).toEqual(
      [
        { variantId: a, quantity: 3 },
        { variantId: b, quantity: 1 },
      ].sort((x, y) => x.variantId.localeCompare(y.variantId)),
    );
  });

  it('reserves nothing when any line is short, naming only the short variants', async () => {
    const plenty = await stocked(10);
    const scarce = await stocked(1);
    const orderId = await order();

    const error: unknown = await reserve(orderId, [
      { variantId: plenty, quantity: 3 },
      { variantId: scarce, quantity: 2 },
    ]).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(InsufficientStockError);
    expect((error as InsufficientStockError).variantIds).toEqual([scarce]);
    // No counts in what the customer could see (#80).
    expect((error as Error).message).not.toMatch(/\b1\b/);
    expect(await stockOf(plenty)).toEqual({ onHand: 10, reserved: 0 });
    expect(
      await database.db
        .select()
        .from(inventoryReservations)
        .where(eq(inventoryReservations.orderId, orderId)),
    ).toEqual([]);
  });

  it('lets exactly one of ten concurrent checkouts take the last unit', async () => {
    const last = await stocked(1);
    const orderIds = await Promise.all(Array.from({ length: 10 }, () => order()));

    const results = await Promise.allSettled(
      orderIds.map((orderId) => reserve(orderId, [{ variantId: last, quantity: 1 }])),
    );

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failures = results.filter((result) => result.status === 'rejected');
    // Every loser is told plainly: no database error leaks through.
    for (const failure of failures) expect(failure.reason).toBeInstanceOf(InsufficientStockError);
    expect(await stockOf(last)).toEqual({ onHand: 1, reserved: 1 });
  });

  it('never deadlocks when orders lock the same variants in opposite order', async () => {
    const a = await stocked(1_000);
    const b = await stocked(1_000);
    const runs = [];
    for (let i = 0; i < 20; i += 1) {
      const [first, second] = await Promise.all([order(), order()]);
      runs.push(
        reserve(first, [
          { variantId: a, quantity: 1 },
          { variantId: b, quantity: 1 },
        ]),
        reserve(second, [
          { variantId: b, quantity: 1 },
          { variantId: a, quantity: 1 },
        ]),
      );
    }

    const results = await Promise.allSettled(runs);

    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    expect(await stockOf(a)).toEqual({ onHand: 1_000, reserved: 40 });
  });

  it('locks stock rows in variant order, whatever order the lines come in (#198 TL2)', async () => {
    // The test holds the higher variant's row; a reservation listing it first must still lock the
    // lower one before waiting, as every reservation does. That shared order is what rules out a
    // deadlock between two orders listing the same variants differently.
    const [low, high] = [await stocked(5), await stocked(5)].sort();
    const held = gate();
    const locked = gate();
    const holder = database.db.transaction(async (tx) => {
      await tx
        .select()
        .from(stockLevels)
        .where(eq(stockLevels.variantId, high ?? ''))
        .for('update');
      locked.open();
      await held.opened;
    });
    await locked.opened;

    const reserving = reserve(await order(), [
      { variantId: high ?? '', quantity: 1 },
      { variantId: low ?? '', quantity: 1 },
    ]);
    let probe: Promise<{ code?: string }>;
    try {
      await waitForLockWaiters(database.db, 1);
      probe = rejection(
        database.db.transaction((tx) =>
          tx
            .select()
            .from(stockLevels)
            .where(eq(stockLevels.variantId, low ?? ''))
            .for('update', { noWait: true }),
        ),
      );
      await probe.catch(() => undefined);
    } finally {
      // Released whatever happened, so a failure here is reported, not a hang.
      held.open();
      await holder;
      await reserving;
    }

    expect((await probe).code).toBe(LOCK_NOT_AVAILABLE);
  });

  it.each([
    ['a zero quantity', [{ quantity: 0 }], 'positive integer'],
    ['a negative quantity', [{ quantity: -1 }], 'positive integer'],
    ['a fractional quantity', [{ quantity: 1.5 }], 'positive integer'],
    ['no lines at all', [], 'Nothing to reserve'],
  ])('refuses to reserve %s (#182 TH7)', async (_name, lines, message) => {
    const variantId = await stocked(5);
    await expect(
      reserve(
        await order(),
        lines.map((line) => ({ variantId, quantity: line.quantity })),
      ),
    ).rejects.toThrow(message);
    expect(await stockOf(variantId)).toEqual({ onHand: 5, reserved: 0 });
  });

  it('releases an order’s stock once, however often it is called', async () => {
    const variantId = await stocked(3);
    const orderId = await order();
    await reserve(orderId, [{ variantId, quantity: 2 }]);

    expect(await release(orderId)).toBe(1);
    expect(await release(orderId)).toBe(0);
    // A cancel racing the expiry job: the second release starts while the first still holds
    // its transaction open, waits for it, and then finds nothing left to release.
    const raced = await order();
    await reserve(raced, [{ variantId, quantity: 3 }]);
    let commitFirst = (): void => undefined;
    const firstMayCommit = new Promise<void>((resolve) => {
      commitFirst = resolve;
    });
    let markReleased = (): void => undefined;
    const firstHasReleased = new Promise<void>((resolve) => {
      markReleased = resolve;
    });
    const first = database.db.transaction(async (tx) => {
      const released = await inventory.release(raced, tx);
      markReleased();
      await firstMayCommit;
      return released;
    });
    await firstHasReleased;
    const second = release(raced);
    await new Promise((resolve) => setTimeout(resolve, 200)); // `second` is now waiting
    commitFirst();
    expect(await Promise.all([first, second])).toEqual([1, 0]);

    expect(await stockOf(variantId)).toEqual({ onHand: 3, reserved: 0 });
    const statuses = await database.db
      .select({ status: inventoryReservations.status })
      .from(inventoryReservations)
      .where(eq(inventoryReservations.variantId, variantId));
    expect(statuses.map((row) => row.status)).toEqual(['released', 'released']);
  });

  it('consumes an order’s stock once: on hand and reserved both go down', async () => {
    const variantId = await stocked(5);
    const orderId = await order();
    await reserve(orderId, [{ variantId, quantity: 2 }]);

    expect(await consume(orderId)).toBe(1);
    expect(await consume(orderId)).toBe(0);
    // Consumed goods are gone, not reserved: releasing afterwards changes nothing.
    expect(await release(orderId)).toBe(0);

    expect(await stockOf(variantId)).toEqual({ onHand: 3, reserved: 0 });
  });

  it('refuses to reserve twice for one order', async () => {
    const variantId = await stocked(5);
    const orderId = await order();
    await reserve(orderId, [{ variantId, quantity: 1 }]);

    await expect(reserve(orderId, [{ variantId, quantity: 1 }])).rejects.toThrow(
      'already has reservations',
    );
    expect(await stockOf(variantId)).toEqual({ onHand: 5, reserved: 1 });
  });

  it('keeps reserved equal to the active reservations through a random mix', async () => {
    const variants = await Promise.all([stocked(20), stocked(20), stocked(20)]);
    // A fixed sequence (no Math.random), so a failure always reproduces.
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
    const placed: string[] = [];
    for (let step = 0; step < 60; step += 1) {
      const action = next(3);
      if (action === 0 || placed.length === 0) {
        const orderId = await order();
        const lines = variants
          .filter(() => next(2) === 0)
          .map((variantId) => ({ variantId, quantity: 1 + next(3) }));
        if (lines.length === 0) continue;
        await reserve(orderId, lines).then(
          () => placed.push(orderId),
          (error: unknown) => {
            if (!(error instanceof InsufficientStockError)) throw error;
          },
        );
      } else {
        const orderId = placed[next(placed.length)] ?? '';
        await (action === 1 ? release(orderId) : consume(orderId));
      }
    }

    expect(new Set(await drift())).toEqual(new Set([0]));
  });

  it('still keeps staff from setting on hand below what is reserved', async () => {
    const variantId = await stocked(5);
    await reserve(await order(), [{ variantId, quantity: 4 }]);

    await expect(
      database.db.transaction((tx) =>
        inventory.setOnHand(
          variantId,
          { onHand: 3, expectedOnHand: 5, reason: 'correction' },
          { actorId: null, requestId: null },
          tx,
        ),
      ),
    ).rejects.toMatchObject({ code: 'below_reserved' });
    const [reservation] = await database.db
      .select({ status: inventoryReservations.status })
      .from(inventoryReservations)
      .where(and(eq(inventoryReservations.variantId, variantId)));
    expect(reservation?.status).toBe('active');
  });
});
