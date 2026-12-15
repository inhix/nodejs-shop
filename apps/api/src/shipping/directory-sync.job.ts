import { setTimeout as sleep } from 'node:timers/promises';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { and, count, eq, lt, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { z } from 'zod';

import { DRIZZLE, PG_POOL } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { searchKey } from './search-key.js';
import { deliveryCities, pickupPoints } from './shipping.schema.js';
import { SHIPPING_PROVIDER, ShippingProviderError } from './shipping-provider.js';
import type { DirectoryPage, ShippingProvider } from './shipping-provider.js';

/**
 * A complete sync that finds fewer offered points than this share of the active ones
 * deactivates nothing (#241, decision 3): a truncated answer from the carrier must not close
 * half the country's branches.
 */
export const MIN_SEEN_SHARE = 0.8;

/** Between pages, so the nightly sync stays under the carrier's rate limit (ADR 0020). */
const DEFAULT_PAGE_PAUSE_MS = 1_000;

/** One sync at a time, across every worker process (a session-level advisory lock). */
const LOCK_NAME = 'shipping:directory-sync';

/** A carrier answering with more pages than this is looping; stop rather than spin. */
const MAX_PAGES = 1_000;

export interface DirectorySyncOptions {
  /** Tests shorten the pause between pages. */
  readonly pagePauseMs?: number;
}

/** Injection token for `DirectorySyncOptions`. */
export const DIRECTORY_SYNC_OPTIONS = Symbol('DIRECTORY_SYNC_OPTIONS');

export type DirectorySyncResult =
  | { readonly outcome: 'disabled' }
  | { readonly outcome: 'already_running' }
  | {
      readonly outcome: 'synced';
      readonly cities: number;
      readonly points: number;
      readonly offered: number;
      readonly deactivated: number;
      /** True when the share check refused to deactivate anything. */
      readonly deactivationSkipped: boolean;
      readonly skipped: number;
      readonly unknownCity: number;
    };

/**
 * Copies the carrier's cities and pickup points into Postgres, every night at 03:00 Kyiv time
 * (ADR 0020, #241). Checkout and the storefront read the copy, never the live API.
 *
 * - Upserts by `(carrier, provider_ref)`; every row seen gets `last_seen_at` = the sync's start.
 * - Only a complete sync deactivates points it did not see, and only if it saw at least
 *   `MIN_SEEN_SHARE` of the active ones. A failed sync deactivates nothing; the job retries.
 * - Rows are never deleted: orders and shipments refer to them.
 * - A city is active while it has an active point.
 *
 * Idempotent: a second run changes nothing but `last_seen_at`. Without an API key (development,
 * tests) it logs and does nothing.
 */
@Injectable()
export class DirectorySyncJob implements JobHandler<Record<string, never>> {
  readonly queue = 'shipping';
  readonly name = 'shipping.sync_directory';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '0 3 * * *', tz: 'Europe/Kyiv' };

  private readonly logger = new Logger(DirectorySyncJob.name);
  private readonly pagePauseMs: number;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SHIPPING_PROVIDER) private readonly provider: ShippingProvider | undefined,
    @Optional() @Inject(DIRECTORY_SYNC_OPTIONS) options?: DirectorySyncOptions,
  ) {
    this.pagePauseMs = options?.pagePauseMs ?? DEFAULT_PAGE_PAUSE_MS;
  }

  async handle(): Promise<void> {
    try {
      await this.sync();
    } catch (error) {
      // Refused (a bad key, say): retrying the same call cannot help. Fail now, visibly.
      if (error instanceof ShippingProviderError && !error.retryable) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  }

  /** Whether the directory holds no city yet (the worker then syncs at start, decision 8). */
  async isEmpty(): Promise<boolean> {
    const [row] = await this.db.select({ id: deliveryCities.id }).from(deliveryCities).limit(1);
    return row === undefined;
  }

  async sync(): Promise<DirectorySyncResult> {
    const provider = this.provider;
    if (provider === undefined) {
      this.logger.log('Directory sync is disabled: NOVA_POSHTA_API_KEY is not set');
      return { outcome: 'disabled' };
    }
    const client = await this.pool.connect();
    try {
      const locked = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
        [LOCK_NAME],
      );
      if (locked.rows[0]?.locked !== true) {
        this.logger.warn('Directory sync skipped: another sync is running');
        return { outcome: 'already_running' };
      }
      try {
        return await this.syncLocked(provider);
      } finally {
        // Postgres also releases it when the connection closes.
        await client
          .query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [LOCK_NAME])
          .catch(() => undefined);
      }
    } finally {
      client.release();
    }
  }

  private async syncLocked(provider: ShippingProvider): Promise<DirectorySyncResult> {
    const startedAt = await this.databaseNow();
    const carrier = provider.carrier;
    let skipped = 0;

    let cities = 0;
    await this.eachPage(
      (page) => provider.listCities(page),
      async (page) => {
        skipped += page.skipped;
        cities += page.items.length;
        if (page.items.length === 0) return;
        await this.db
          .insert(deliveryCities)
          .values(
            page.items.map((city) => ({
              carrier,
              providerRef: city.providerRef,
              name: city.name,
              region: city.region,
              searchKey: searchKey(city.name),
              lastSeenAt: startedAt,
            })),
          )
          .onConflictDoUpdate({
            target: [deliveryCities.carrier, deliveryCities.providerRef],
            set: {
              name: excluded('name'),
              region: excluded('region'),
              searchKey: excluded('search_key'),
              lastSeenAt: excluded('last_seen_at'),
              updatedAt: sql`now()`,
            },
          });
      },
    );

    const cityIds = new Map(
      (
        await this.db
          .select({ id: deliveryCities.id, providerRef: deliveryCities.providerRef })
          .from(deliveryCities)
          .where(eq(deliveryCities.carrier, carrier))
      ).map((city) => [city.providerRef, city.id]),
    );

    let points = 0;
    let offered = 0;
    let unknownCity = 0;
    await this.eachPage(
      (page) => provider.listPoints(page),
      async (page) => {
        skipped += page.skipped;
        const rows = page.items.flatMap((point) => {
          const cityId = cityIds.get(point.cityRef);
          if (cityId === undefined) {
            unknownCity += 1;
            return [];
          }
          if (point.offered) offered += 1;
          return [
            {
              cityId,
              carrier,
              providerRef: point.providerRef,
              kind: point.kind,
              number: point.number,
              name: point.name,
              shortAddress: point.shortAddress,
              searchKey: searchKey(`${point.number} ${point.shortAddress}`),
              postalCode: point.postalCode,
              latitude: point.latitude,
              longitude: point.longitude,
              maxWeightKg: point.maxWeightKg,
              schedule: point.schedule,
              providerType: point.providerType,
              providerCategory: point.providerCategory,
              providerStatus: point.providerStatus,
              isActive: point.offered,
              lastSeenAt: startedAt,
            },
          ];
        });
        points += rows.length;
        if (rows.length === 0) return;
        await this.db
          .insert(pickupPoints)
          .values(rows)
          .onConflictDoUpdate({
            target: [pickupPoints.carrier, pickupPoints.providerRef],
            set: {
              cityId: excluded('city_id'),
              kind: excluded('kind'),
              number: excluded('number'),
              name: excluded('name'),
              shortAddress: excluded('short_address'),
              searchKey: excluded('search_key'),
              postalCode: excluded('postal_code'),
              latitude: excluded('latitude'),
              longitude: excluded('longitude'),
              maxWeightKg: excluded('max_weight_kg'),
              schedule: excluded('schedule'),
              providerType: excluded('provider_type'),
              providerCategory: excluded('provider_category'),
              providerStatus: excluded('provider_status'),
              isActive: excluded('is_active'),
              lastSeenAt: excluded('last_seen_at'),
              updatedAt: sql`now()`,
            },
          });
      },
    );

    const { deactivated, deactivationSkipped } = await this.finish(carrier, startedAt, offered);
    const result = {
      outcome: 'synced',
      cities,
      points,
      offered,
      deactivated,
      deactivationSkipped,
      skipped,
      unknownCity,
    } as const;
    this.logger.log(result, 'Synced the delivery directory');
    if (skipped + unknownCity > 0) {
      this.logger.warn({ skipped, unknownCity }, 'Some directory rows could not be stored');
    }
    return result;
  }

  /** Deactivates unseen points (unless the share check refuses) and recomputes active cities. */
  private async finish(
    carrier: ShippingProvider['carrier'],
    startedAt: Date,
    offeredSeen: number,
  ): Promise<{ deactivated: number; deactivationSkipped: boolean }> {
    return this.db.transaction(async (tx) => {
      const [active] = await tx
        .select({ count: count() })
        .from(pickupPoints)
        .where(and(eq(pickupPoints.carrier, carrier), eq(pickupPoints.isActive, true)));
      // Active now: the offered points this run stored, plus active points it did not see. The
      // check refuses when deactivating the unseen ones would close over 20% of them.
      const activeBefore = active?.count ?? 0;
      let deactivated = 0;
      const deactivationSkipped = offeredSeen < MIN_SEEN_SHARE * activeBefore;
      if (deactivationSkipped) {
        this.logger.error(
          { offeredSeen, activeBefore },
          'Directory sync saw too few points; deactivated nothing',
        );
      } else {
        const gone = await tx
          .update(pickupPoints)
          .set({ isActive: false })
          .where(
            and(
              eq(pickupPoints.carrier, carrier),
              eq(pickupPoints.isActive, true),
              lt(pickupPoints.lastSeenAt, startedAt),
            ),
          )
          .returning({ id: pickupPoints.id });
        deactivated = gone.length;
      }
      await tx.execute(sql`
        UPDATE ${deliveryCities} AS c
        SET is_active = w.has_points, updated_at = now()
        FROM (
          SELECT c2.id, EXISTS (
            SELECT 1 FROM ${pickupPoints} AS p WHERE p.city_id = c2.id AND p.is_active
          ) AS has_points
          FROM ${deliveryCities} AS c2
          WHERE c2.carrier = ${carrier}
        ) AS w
        WHERE c.id = w.id AND c.is_active IS DISTINCT FROM w.has_points
      `);
      return { deactivated, deactivationSkipped };
    });
  }

  /** Fetches every page in order, pausing between them, and hands each to `store`. */
  private async eachPage<T>(
    fetchPage: (page: number) => Promise<DirectoryPage<T>>,
    store: (page: DirectoryPage<T>) => Promise<void>,
  ): Promise<void> {
    let seen = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      if (page > 1) await sleep(this.pagePauseMs);
      const result = await fetchPage(page);
      await store(result);
      seen += result.items.length + result.skipped;
      if (result.items.length + result.skipped === 0 || seen >= result.total) return;
    }
    throw new Error(`The directory has more than ${String(MAX_PAGES)} pages`);
  }

  private async databaseNow(): Promise<Date> {
    const result = await this.db.execute<{ now: Date }>(sql`SELECT now() AS now`);
    const now = result.rows[0]?.now;
    if (now === undefined) throw new Error('Postgres did not answer SELECT now()');
    return new Date(now);
  }
}

/** `excluded.<column>` in an upsert: the value the insert tried to write. Code constants only. */
function excluded(column: string) {
  return sql.raw(`excluded.${column}`);
}
