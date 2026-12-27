import { randomUUID } from 'node:crypto';

import type { Measure } from '@shop/contracts';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import type { Transaction } from '../../src/database/drizzle.js';
import { stockMoved } from '../../src/inventory/inventory.events.js';
import { InsufficientStockError, InventoryService } from '../../src/inventory/inventory.service.js';
import type { ReservationLine } from '../../src/inventory/inventory.service.js';
import { inventoryReservations, stockLevels } from '../../src/inventory/inventory.schema.js';
import { orders } from '../../src/orders/orders.schema.js';
import { AuditService } from '../../src/platform/audit/audit.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import {
  LOCK_NOT_AVAILABLE,
  rejection,
  createTestDatabase,
  waitForLockWait,
} from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('stock reservations (real Postgres)', () => {
  let database: MigratedDatabase;
  let inventory: InventoryService;
  let counter = 0;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;

  beforeAll(async () => {
    database = await createTestDatabase();
    inventory = new InventoryService(
      database.db,
      new AuditService(database.db),
      new OutboxService(database.db),
    );
  });

  afterAll(async () => {
    await database.stop();
  });

  /** A variant with `onHand` units in stock. */
  async function stocked(onHand: number, measure: Measure = 'piece'): Promise<string> {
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
      .values({ productId: product?.id ?? '', sku: unique('SKU'), priceAmount: 125_000, measure })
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

  async function versionOf(variantId: string): Promise<number> {
    return (await inventory.stockFor([variantId])).get(variantId)?.version ?? 0;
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

  it('tells what an order took or gave back, for the shop to refresh (#643)', async () => {
    const [a, b] = [await stocked(3), await stocked(1)];
    const orderId = await order();
    const told = async () => {
      const rows = await database.db
        .delete(outboxEvents)
        .where(eq(outboxEvents.aggregateId, orderId))
        .returning({ type: outboxEvents.eventType, payload: outboxEvents.payload });
      return rows.map(({ type, payload }) => ({
        type,
        variants: Object.fromEntries(
          stockMoved.schema
            .parse(payload)
            .variants.map(({ variantId, before, after }) => [variantId, [before, after]]),
        ),
      }));
    };

    await reserve(orderId, [
      { variantId: b, quantity: 1 },
      { variantId: a, quantity: 1 },
      { variantId: a, quantity: 1 },
    ]);
    expect(await told()).toEqual([{ type: 'stock.moved', variants: { [a]: [3, 1], [b]: [1, 0] } }]);
    await release(orderId);
    expect(await told()).toEqual([{ type: 'stock.moved', variants: { [a]: [1, 3], [b]: [0, 1] } }]);
    // Nothing left to give back.
    await release(orderId);
    expect(await told()).toEqual([]);
  });

  it('tells nothing when an order is refused or its parcel leaves (#643)', async () => {
    const variantId = await stocked(1);
    const [refused, sent] = [await order(), await order()];
    await expect(reserve(refused, [{ variantId, quantity: 2 }])).rejects.toThrow();
    await reserve(sent, [{ variantId, quantity: 1 }]);
    await consume(sent);
    const rows = await database.db
      .select({ orderId: outboxEvents.aggregateId })
      .from(outboxEvents)
      .where(inArray(outboxEvents.aggregateId, [refused, sent]));
    expect(rows).toEqual([{ orderId: sent }]);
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

  describe('the version of a stock row (#484 W1)', () => {
    it('rises by one with every kind of change, and only for the variants changed', async () => {
      const variantId = await stocked(10);
      const other = await stocked(10);
      const [first, second] = [await order(), await order()];
      const lines = [{ variantId, quantity: 2 }];
      expect(await versionOf(variantId)).toBe(1);

      await reserve(first, lines);
      expect(await versionOf(variantId)).toBe(2);
      await release(first);
      expect(await versionOf(variantId)).toBe(3);
      await reserve(second, lines);
      await consume(second);
      expect(await versionOf(variantId)).toBe(5);
      const saved = await database.db.transaction((tx) =>
        inventory.setAvailable(
          variantId,
          { available: 7, version: 5, reason: 'count' },
          { actorId: null, requestId: null },
          tx,
        ),
      );
      expect(saved.version).toBe(6);
      expect(await versionOf(variantId)).toBe(6);
      expect(await versionOf(other)).toBe(1);
    });

    it('stays when nothing changed: a repeated release, or an order that was refused', async () => {
      const variantId = await stocked(2);
      const orderId = await order();
      await reserve(orderId, [{ variantId, quantity: 2 }]);
      await release(orderId);
      await release(orderId);
      await expect(reserve(await order(), [{ variantId, quantity: 3 }])).rejects.toThrow(
        InsufficientStockError,
      );
      expect(await versionOf(variantId)).toBe(3);
    });

    it('rises with a write that does not name it, so new code cannot forget it', async () => {
      const variantId = await stocked(10);
      const change = () =>
        database.db
          .update(stockLevels)
          .set({ onHand: sql`${stockLevels.onHand} - 1` })
          .where(eq(stockLevels.variantId, variantId));
      await Promise.all([change(), change(), change()]);
      expect(await versionOf(variantId)).toBe(4);
      await database.db
        .insert(stockLevels)
        .values({ variantId })
        .onConflictDoUpdate({ target: stockLevels.variantId, set: { onHand: 1 } });
      expect(await versionOf(variantId)).toBe(5);
    });
  });

  // Fabric counts in 10 cm steps: 45.3 m on the roll, 2.5 m of it ordered.
  describe.each([
    { measure: 'piece', onHand: 10, ordered: 2 },
    { measure: 'length', onHand: 453, ordered: 25 },
  ] as const)('a staff count of $measure (#484 W1)', ({ measure, onHand, ordered }) => {
    const NEW = 3;
    /** The variant with one open order, as the page showed it to the person counting. */
    async function counted() {
      const variantId = await stocked(onHand, measure);
      const orderId = await order();
      await reserve(orderId, [{ variantId, quantity: ordered }]);
      return { variantId, orderId, version: await versionOf(variantId) };
    }
    type Counted = Awaited<ReturnType<typeof counted>>;

    /** Saves `available` as free to sell, on the stock that `counted` gave. */
    const count = (
      { variantId, version }: Pick<Counted, 'variantId' | 'version'>,
      available: number,
      tx: Transaction,
    ) =>
      inventory.setAvailable(
        variantId,
        { available, version, reason: 'count' },
        { actorId: null, requestId: null },
        tx,
      );
    const FREE = onHand - ordered;

    /** What can happen to the stock while somebody counts, and what it leaves. */
    const EVENTS: [string, (at: Counted, tx: Transaction) => Promise<unknown>, object][] = [
      [
        'a checkout',
        async ({ variantId }, tx) =>
          inventory.reserve(await order(), [{ variantId, quantity: NEW }], tx),
        { onHand, reserved: ordered + NEW },
      ],
      [
        'a cancelled or expired order',
        ({ orderId }, tx) => inventory.release(orderId, tx),
        { onHand, reserved: 0 },
      ],
      [
        'an accepted parcel',
        ({ orderId }, tx) => inventory.consume(orderId, tx),
        { onHand: onHand - ordered, reserved: 0 },
      ],
      [
        "a colleague's delivery",
        (at, tx) => count(at, FREE + NEW, tx),
        { onHand: onHand + NEW, reserved: ordered },
      ],
      [
        'a delivery that an order took whole, so as much is free as before',
        async (at, tx) => {
          const { variantId } = at;
          await count(at, FREE + NEW, tx);
          await inventory.reserve(await order(), [{ variantId, quantity: NEW }], tx);
        },
        { onHand: onHand + NEW, reserved: ordered + NEW },
      ],
      [
        'an order placed and cancelled, so both numbers are as before',
        async ({ variantId }, tx) => {
          const placed = await order();
          await inventory.reserve(placed, [{ variantId, quantity: NEW }], tx);
          await inventory.release(placed, tx);
        },
        { onHand, reserved: ordered },
      ],
      [
        "a colleague's change and its correction, so both numbers are as before",
        async (at, tx) => {
          const { version } = await count(at, FREE + NEW, tx);
          await count({ ...at, version }, FREE, tx);
        },
        { onHand, reserved: ordered },
      ],
    ];

    it('a parcel accepted after the count takes its goods off once', async () => {
      const at = await counted();
      const { variantId, orderId } = at;
      // The parcel is packed: exactly what is free lies on the shelf.
      await database.db.transaction((tx) => count(at, FREE, tx));
      expect(await stockOf(variantId)).toEqual({ onHand, reserved: ordered });
      await consume(orderId);
      expect(await stockOf(variantId)).toEqual({ onHand: FREE, reserved: 0 });
    });

    it.each(EVENTS)('%s first: the waiting count is refused', async (_name, event, left) => {
      const at = await counted();
      const happened = gate();
      const commit = gate();
      const first = database.db.transaction(async (tx) => {
        await event(at, tx);
        happened.open();
        await commit.opened;
      });
      await happened.opened;
      const second = database.db
        .transaction((tx) => count(at, FREE - 1, tx))
        .catch((error: unknown) => error);
      try {
        await waitForLockWait(database.pool);
      } finally {
        commit.open();
        await first;
      }
      expect(await second).toMatchObject({ code: 'stock_changed' });
      expect(await stockOf(at.variantId)).toEqual(left);
    });

    it('a checkout that fails in the end does not stop the waiting count', async () => {
      const at = await counted();
      const { variantId } = at;
      const happened = gate();
      const fail = gate();
      const first = database.db
        .transaction(async (tx) => {
          await inventory.reserve(await order(), [{ variantId, quantity: NEW }], tx);
          happened.open();
          await fail.opened;
          throw new Error('Checkout failed');
        })
        .catch((error: unknown) => error);
      await happened.opened;
      const second = database.db.transaction((tx) => count(at, FREE - 1, tx));
      try {
        await waitForLockWait(database.pool);
      } finally {
        fail.open();
        await first;
      }
      await second;
      expect(await stockOf(variantId)).toEqual({ onHand: onHand - 1, reserved: ordered });
    });

    /** Saves a count, and starts `event` while the count's transaction is still open. */
    async function countThen<T>(
      at: Counted,
      available: number,
      event: (tx: Transaction) => Promise<T>,
    ): Promise<unknown> {
      const saved = gate();
      const commit = gate();
      const first = database.db.transaction(async (tx) => {
        await count(at, available, tx);
        saved.open();
        await commit.opened;
      });
      await saved.opened;
      const second = database.db.transaction(event).catch((error: unknown) => error);
      try {
        await waitForLockWait(database.pool);
      } finally {
        commit.open();
        await first;
      }
      return second;
    }

    it.each([
      ['a checkout', EVENTS[0]?.[1], { onHand: onHand - 1, reserved: ordered + NEW }],
      ['a cancelled or expired order', EVENTS[1]?.[1], { onHand: onHand - 1, reserved: 0 }],
      ['an accepted parcel', EVENTS[2]?.[1], { onHand: FREE - 1, reserved: 0 }],
    ])('the count first: %s that waited builds on it', async (_name, event, left) => {
      const at = await counted();
      await countThen(at, FREE - 1, async (tx) => event?.(at, tx));
      expect(await stockOf(at.variantId)).toEqual(left);
    });

    it('the count first: a checkout cannot take more than was counted', async () => {
      const at = await counted();
      const { variantId } = at;
      const orderId = await order();
      const outcome = await countThen(at, NEW - 1, (tx) =>
        inventory.reserve(orderId, [{ variantId, quantity: NEW }], tx),
      );
      expect(outcome).toBeInstanceOf(InsufficientStockError);
      expect(await stockOf(variantId)).toEqual({ onHand: NEW - 1 + ordered, reserved: ordered });
    });

    it('the count first: a colleague who counted on the old stock is refused', async () => {
      const at = await counted();
      const outcome = await countThen(at, FREE - 1, (tx) => count(at, FREE, tx));
      expect(outcome).toMatchObject({ code: 'stock_changed' });
      expect(await stockOf(at.variantId)).toEqual({ onHand: onHand - 1, reserved: ordered });
    });
  });
});
