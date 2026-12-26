import { UnrecoverableError } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DirectorySyncJob } from '../../src/shipping/directory-sync.job.js';
import { deliveryCities, pickupPoints } from '../../src/shipping/shipping.schema.js';
import { ShippingProviderError } from '../../src/shipping/shipping-provider.js';
import type {
  CarrierRecipient,
  CreatedWaybill,
  DirectoryCity,
  DirectoryPage,
  DirectoryPoint,
  ShippingProvider,
  TrackedParcel,
} from '../../src/shipping/shipping-provider.js';
import { gate } from '../support/locks.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

/** Small pages, so every test crosses page boundaries. */
const PAGE_SIZE = 2;

function city(ref: string, name = `Місто ${ref}`): DirectoryCity {
  return { providerRef: ref, name, region: 'Київська' };
}

function point(ref: string, cityRef: string, change: Partial<DirectoryPoint> = {}): DirectoryPoint {
  return {
    providerRef: ref,
    cityRef,
    kind: 'branch',
    offered: true,
    number: ref.replace(/\D/g, '') || '1',
    name: `Відділення №${ref}: вул. Тестова, 1`,
    shortAddress: 'Місто, Тестова, 1',
    postalCode: '01001',
    latitude: 50.45,
    longitude: 30.52,
    maxWeightKg: 30,
    schedule: { Monday: '08:00-20:00' },
    providerType: '841339c7-591a-42e2-8233-7a0a00f0ed6f',
    providerCategory: 'Branch',
    providerStatus: 'Working',
    ...change,
  };
}

/** An in-memory carrier: pages its lists, can fail on a page, can hold a call open. */
class FakeCarrier implements ShippingProvider {
  readonly carrier = 'nova_poshta' as const;
  readonly canCreateWaybills = false;
  cities: DirectoryCity[] = [];
  points: DirectoryPoint[] = [];
  failPointsOnPage: number | undefined;
  failure: Error = new ShippingProviderError('nova_poshta', 'down', { retryable: true });
  hold: Promise<void> | undefined;
  /** `Ref`s of points it still lists, in rows the provider cannot read. */
  unreadable: string[] = [];
  /** Rows the carrier counts in its total but never sends. */
  missing = 0;
  calls = 0;

  listCities(page: number): Promise<DirectoryPage<DirectoryCity>> {
    return this.page(this.cities, page);
  }

  async listPoints(page: number): Promise<DirectoryPage<DirectoryPoint>> {
    if (page === this.failPointsOnPage) throw this.failure;
    const { items, total } = await this.page(this.points, page);
    const refs = page === 1 ? this.unreadable : [];
    return {
      items,
      total: total + this.unreadable.length,
      skipped: refs.length,
      skippedRefs: refs,
    };
  }

  createRecipient(): Promise<CarrierRecipient> {
    return Promise.reject(new Error('not used by the sync'));
  }

  createWaybill(): Promise<CreatedWaybill> {
    return Promise.reject(new Error('not used by the sync'));
  }

  deleteWaybill(): Promise<void> {
    return Promise.reject(new Error('not used by the sync'));
  }

  track(): Promise<TrackedParcel[]> {
    return Promise.reject(new Error('not used by the sync'));
  }

  printWaybills(): Promise<Buffer> {
    return Promise.reject(new Error('not used by the sync'));
  }

  private async page<T>(items: readonly T[], page: number): Promise<DirectoryPage<T>> {
    this.calls += 1;
    if (this.hold !== undefined) await this.hold;
    const start = (page - 1) * PAGE_SIZE;
    return {
      items: items.slice(start, start + PAGE_SIZE),
      total: items.length + this.missing,
      skipped: 0,
    };
  }
}

describe('directory sync (real Postgres, fake carrier)', () => {
  let database: MigratedDatabase;
  let carrier: FakeCarrier;
  let job: DirectorySyncJob;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  beforeEach(async () => {
    await database.db.delete(pickupPoints);
    await database.db.delete(deliveryCities);
    carrier = new FakeCarrier();
    carrier.cities = [city('c1', 'Київ'), city('c2', 'Кам’янське'), city('c3', 'Село без пошти')];
    carrier.points = [
      point('p1', 'c1'),
      point('p2', 'c1', { kind: 'locker', providerCategory: 'Postomat' }),
      point('p3', 'c2'),
      // A locker for one building: stored, never offered.
      point('p4', 'c2', { kind: 'locker', offered: false }),
      // Another carrier's locker: stored with no kind.
      point('p5', 'c1', { kind: null, offered: false }),
    ];
    job = new DirectorySyncJob(database.db, database.pool, carrier, { pagePauseMs: 0 });
  });

  async function activePoints(): Promise<string[]> {
    const rows = await database.db
      .select({ ref: pickupPoints.providerRef })
      .from(pickupPoints)
      .where(eq(pickupPoints.isActive, true));
    return rows.map((row) => row.ref).sort();
  }

  async function activeCities(): Promise<string[]> {
    const rows = await database.db
      .select({ ref: deliveryCities.providerRef })
      .from(deliveryCities)
      .where(eq(deliveryCities.isActive, true));
    return rows.map((row) => row.ref).sort();
  }

  it('copies every city and point, offering only the points customers can pick', async () => {
    const result = await job.sync();
    expect(result).toEqual({
      outcome: 'synced',
      cities: 3,
      points: 5,
      offered: 3,
      deactivated: 0,
      deactivationSkipped: false,
      skipped: 0,
      unknownCity: 0,
    });
    expect(await activePoints()).toEqual(['p1', 'p2', 'p3']);
    const stored = await database.db.select().from(pickupPoints);
    expect(stored).toHaveLength(5);
    expect(stored.find((row) => row.providerRef === 'p5')).toMatchObject({
      kind: null,
      isActive: false,
    });
  });

  it('activates a city only while it has an active point (#241, decision 9)', async () => {
    await job.sync();
    expect(await activeCities()).toEqual(['c1', 'c2']);
  });

  it('stores search keys with apostrophes unified (#241, decision 6)', async () => {
    await job.sync();
    const [stored] = await database.db
      .select({ searchKey: deliveryCities.searchKey })
      .from(deliveryCities)
      .where(eq(deliveryCities.providerRef, 'c2'));
    expect(stored?.searchKey).toBe("кам'янське");
  });

  it('updates rows it has seen before instead of adding them again', async () => {
    await job.sync();
    carrier.cities = carrier.cities.map((row) =>
      row.providerRef === 'c1' ? { ...row, name: 'Київ (оновлено)' } : row,
    );
    carrier.points = carrier.points.map((row) =>
      row.providerRef === 'p1' ? { ...row, shortAddress: 'Київ, Нова, 2' } : row,
    );
    await job.sync();
    expect(await database.db.select().from(deliveryCities)).toHaveLength(3);
    expect(await database.db.select().from(pickupPoints)).toHaveLength(5);
    const [p1] = await database.db
      .select()
      .from(pickupPoints)
      .where(eq(pickupPoints.providerRef, 'p1'));
    expect(p1?.shortAddress).toBe('Київ, Нова, 2');
    const [c1] = await database.db
      .select()
      .from(deliveryCities)
      .where(eq(deliveryCities.providerRef, 'c1'));
    expect(c1?.name).toBe('Київ (оновлено)');
    expect(c1?.updatedAt.getTime()).toBeGreaterThan(c1?.createdAt.getTime() ?? Infinity);
  });

  it('deactivates a point that left the directory, never deleting it, and its emptied city', async () => {
    // Six active points, so losing one stays within the share check (1 of 6 < 20%).
    carrier.points.push(point('p6', 'c1'), point('p7', 'c1'), point('p8', 'c1'));
    await job.sync();
    carrier.points = carrier.points.filter((row) => row.providerRef !== 'p3');
    const result = await job.sync();
    expect(result).toMatchObject({ deactivated: 1, deactivationSkipped: false });
    expect(await activePoints()).toEqual(['p1', 'p2', 'p6', 'p7', 'p8']);
    expect(await database.db.select().from(pickupPoints)).toHaveLength(8);
    // Kam'yanske's only offered point left; its residents-only locker does not count.
    expect(await activeCities()).toEqual(['c1']);
  });

  it('deactivates a point the carrier now marks closed', async () => {
    // Six active points: closing one stays within the share check.
    carrier.points.push(point('p6', 'c1'), point('p7', 'c1'), point('p8', 'c1'));
    await job.sync();
    carrier.points = carrier.points.map((row) =>
      row.providerRef === 'p2' ? { ...row, offered: false, providerStatus: 'Closed' } : row,
    );
    expect(await job.sync()).toMatchObject({ deactivated: 1, deactivationSkipped: false });
    expect(await activePoints()).toEqual(['p1', 'p3', 'p6', 'p7', 'p8']);
  });

  it('closes nothing when every point comes back as closed, and fails for staff (#470 S3)', async () => {
    await job.sync();
    carrier.points = carrier.points.map((row) => ({
      ...row,
      kind: null,
      offered: false,
      providerStatus: 'Renamed',
    }));
    expect(await job.sync()).toMatchObject({ deactivated: 0, deactivationSkipped: true });
    expect(await activePoints()).toEqual(['p1', 'p2', 'p3']);
    expect(await activeCities()).toEqual(['c1', 'c2']);
    // A failed job is what alerts staff; the same answer again would not help.
    await expect(job.handle()).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it.each([
    ['closes 1 of 5 active points', 1, false],
    ['refuses to close 2 of 5, however many closed ones there are', 2, true],
  ])('%s', async (_case, lost, refused) => {
    const active = ['a1', 'a2', 'a3', 'a4', 'a5'].map((ref) => point(ref, 'c1'));
    const closed = ['z1', 'z2', 'z3', 'z4', 'z5', 'z6', 'z7'].map((ref) =>
      point(ref, 'c1', { offered: false }),
    );
    carrier.points = [...active, ...closed];
    await job.sync();
    // New branches do not make up for the lost ones.
    carrier.points = [...active.slice(lost), ...closed, point('n1', 'c1'), point('n2', 'c1')];
    expect(await job.sync()).toMatchObject({
      deactivated: refused ? 0 : lost,
      deactivationSkipped: refused,
    });
  });

  it('deactivates nothing when a sync sees too few points (#241, decision 3)', async () => {
    await job.sync();
    // A truncated answer: one of three active points.
    carrier.points = [point('p1', 'c1')];
    const result = await job.sync();
    expect(result).toMatchObject({ deactivated: 0, deactivationSkipped: true });
    expect(await activePoints()).toEqual(['p1', 'p2', 'p3']);
  });

  it('deactivates nothing when the sync fails halfway, and the job retries', async () => {
    await job.sync();
    // Two closed points are stored before the third page fails.
    carrier.points = carrier.points.map((row) => ({ ...row, offered: false }));
    carrier.failPointsOnPage = 3;
    await expect(job.handle()).rejects.toBeInstanceOf(ShippingProviderError);
    expect(await activePoints()).toEqual(['p1', 'p2', 'p3']);
  });

  it('fails for good, without retries, when the carrier refuses (a bad key)', async () => {
    carrier.failPointsOnPage = 1;
    carrier.failure = new ShippingProviderError('nova_poshta', 'refused: 20000200001');
    await expect(job.handle()).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('fails, to be tried again, when the carrier sends fewer rows than it counts (#470 S11)', async () => {
    await job.sync();
    carrier.missing = 1;
    await expect(job.handle()).rejects.not.toBeInstanceOf(UnrecoverableError);
    expect(await activePoints()).toEqual(['p1', 'p2', 'p3']);
  });

  it('stores the other rows of a page with an odd one (#470 S12)', async () => {
    carrier.points = [
      point('p1', 'c1'),
      point('p1', 'c1', { shortAddress: 'Київ, Нова, 2' }),
      point('p2', 'c1', { name: 'NUL \u0000' }),
      point('p3', 'c2'),
    ];
    carrier.cities.push(city('c4', 'NUL \u0000'));
    expect(await job.sync()).toMatchObject({ cities: 3, points: 3, skipped: 2 });
    expect(await activePoints()).toEqual(['p1', 'p3']);
    const [p1] = await database.db
      .select()
      .from(pickupPoints)
      .where(eq(pickupPoints.providerRef, 'p1'));
    expect(p1?.shortAddress).toBe('Київ, Нова, 2');
  });

  describe('a point still listed whose row could not be stored (#581)', () => {
    /** Ten active points, so two are the most a sync may close. */
    const refs = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9'];

    beforeEach(async () => {
      carrier.points = refs.map((ref) => point(ref, 'c1'));
      await job.sync();
    });

    it('stays open, while one that is gone closes', async () => {
      carrier.points = refs.slice(2).map((ref) => point(ref, 'c1'));
      carrier.unreadable = ['a0', 'NUL \u0000'];
      expect(await job.sync()).toMatchObject({ deactivated: 1, skipped: 2 });
      expect(await activePoints()).toEqual(refs.filter((ref) => ref !== 'a1'));
    });

    it('stays open when Postgres refuses its row, unless it is closed', async () => {
      const odd = { name: 'NUL \u0000' };
      carrier.points = [
        point('a0', 'c1', odd),
        point('a1', 'c1', { ...odd, offered: false }),
        ...refs.slice(2).map((ref) => point(ref, 'c1')),
      ];
      expect(await job.sync()).toMatchObject({ deactivated: 1, skipped: 2 });
      expect(await activePoints()).toEqual(refs.filter((ref) => ref !== 'a1'));
    });

    it('stays open when it moved to a city we do not know', async () => {
      carrier.points = refs.map((ref) => point(ref, ref === 'a0' ? 'unknown-city' : 'c1'));
      expect(await job.sync()).toMatchObject({ deactivated: 0, unknownCity: 1 });
      expect(await activePoints()).toEqual(refs);
    });

    it('still counts in the share that fails the job for staff', async () => {
      carrier.points = refs.slice(3).map((ref) => point(ref, 'c1'));
      carrier.unreadable = refs.slice(0, 3);
      expect(await job.sync()).toMatchObject({ deactivated: 0, deactivationSkipped: true });
      expect(await activePoints()).toEqual(refs);
    });
  });

  it('does not take a lost database for an odd row', async () => {
    const lost = Object.assign(new Error('terminating connection'), { code: '57P01' });
    vi.spyOn(database.db, 'insert').mockImplementationOnce(() => {
      throw lost;
    });
    await expect(job.sync()).rejects.toBe(lost);
  });

  it('counts points whose city it does not know, and stores the rest', async () => {
    carrier.points.push(point('p9', 'unknown-city'));
    const result = await job.sync();
    expect(result).toMatchObject({ points: 5, unknownCity: 1 });
  });

  it('runs one sync at a time: a second one skips while the first holds the lock', async () => {
    const held = gate();
    carrier.hold = held.opened;
    const first = job.sync();
    // Wait until the first sync is inside, holding the lock.
    while (carrier.calls === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await new DirectorySyncJob(database.db, database.pool, carrier, {
      pagePauseMs: 0,
    }).sync();
    expect(second).toEqual({ outcome: 'already_running' });
    held.open();
    expect(await first).toMatchObject({ outcome: 'synced' });
    // The lock is released: the next sync runs.
    carrier.hold = undefined;
    expect(await job.sync()).toMatchObject({ outcome: 'synced' });
  });

  it('does nothing without a carrier (no API key)', async () => {
    const disabled = new DirectorySyncJob(database.db, database.pool, undefined, {
      pagePauseMs: 0,
    });
    expect(await disabled.sync()).toEqual({ outcome: 'disabled' });
    expect(await disabled.isEmpty()).toBe(true);
  });

  it('runs every night at 03:00 Kyiv time on the shipping queue', () => {
    expect(job.queue).toBe('shipping');
    expect(job.schedule).toEqual({ pattern: '0 3 * * *', tz: 'Europe/Kyiv' });
  });
});
