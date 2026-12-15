import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type {
  DeliveryCityList,
  PickupPoint,
  PickupPointKind,
  PickupPointList,
  StoreCitySearchQuery,
  StorePickupPointListQuery,
} from '@shop/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { searchKey } from './search-key.js';
import { deliveryCities, pickupPoints } from './shipping.schema.js';
import type { WeeklySchedule } from './shipping.schema.js';

/** The last point of a page, in the points' order: number length, number, ID. */
const pointCursorSchema = z.strictObject({
  length: z.int().min(0).max(64),
  number: z.string().max(64),
  id: z.uuid(),
});

/**
 * The storefront's delivery picker (#243): searches the nightly copy of the carrier's directory
 * in Postgres (ADR 0020), never the live API. Only active cities and points are ever returned.
 */
@Injectable()
export class StoreDeliveryService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** Names starting with `q`; the cities with most active points first (#243, decision 1). */
  async cities(query: StoreCitySearchQuery): Promise<DeliveryCityList> {
    const result = await this.db.execute<{ id: string; name: string; region: string }>(sql`
      SELECT c.id, c.name, c.region
      FROM ${deliveryCities} AS c
      CROSS JOIN LATERAL (
        SELECT count(*) AS points FROM ${pickupPoints} AS p
        WHERE p.city_id = c.id AND p.is_active
      ) AS counted
      WHERE c.is_active AND c.search_key LIKE ${startsWith(query.q)} ESCAPE '\\'
      ORDER BY counted.points DESC, c.name, c.id
      LIMIT ${query.limit}
    `);
    return { items: result.rows.map(({ id, name, region }) => ({ id, name, region })) };
  }

  /** A city's active points by number, keyset-paginated (#243, decision 2). */
  async points(query: StorePickupPointListQuery): Promise<PickupPointList> {
    const [city] = await this.db
      .select({ id: deliveryCities.id })
      .from(deliveryCities)
      .where(and(eq(deliveryCities.id, query.cityId), eq(deliveryCities.isActive, true)));
    if (city === undefined) {
      throw new ProblemException(HttpStatus.NOT_FOUND, { detail: 'No such city.' });
    }

    const after =
      query.cursor === undefined ? undefined : decodeCursor(query.cursor, pointCursorSchema);
    const filters: SQL[] = [sql`p.city_id = ${query.cityId}`, sql`p.is_active`];
    if (query.kind !== undefined) filters.push(sql`p.kind = ${query.kind}`);
    // Lockers take no cash-on-delivery parcels (ADR 0020). `kind=locker&cod=true` finds none.
    if (query.cod === true) filters.push(sql`p.kind = 'branch'`);
    if (query.q !== undefined) {
      // The key is "<number> <address>": its start is the number's, " x" a word's start.
      filters.push(
        sql`(p.search_key LIKE ${startsWith(query.q)} ESCAPE '\\' OR p.search_key LIKE ${wordStartsWith(query.q)} ESCAPE '\\')`,
      );
    }
    if (after !== undefined) {
      filters.push(
        sql`(length(p.number), p.number, p.id) > (${after.length}, ${after.number}, ${after.id})`,
      );
    }

    const result = await this.db.execute<PointRow>(sql`
      SELECT p.id, p.kind, p.number, p.name, p.short_address, p.postal_code, p.max_weight_kg,
        p.schedule, p.latitude, p.longitude
      FROM ${pickupPoints} AS p
      WHERE ${sql.join(filters, sql` AND `)}
      ORDER BY length(p.number), p.number, p.id
      LIMIT ${query.limit + 1}
    `);
    const rows = result.rows.slice(0, query.limit);
    const last = rows.at(-1);
    return {
      items: rows.map(toPickupPoint),
      nextCursor:
        result.rows.length > query.limit && last !== undefined
          ? encodeCursor({ length: last.number.length, number: last.number, id: last.id })
          : null,
    };
  }
}

interface PointRow extends Record<string, unknown> {
  id: string;
  kind: PickupPointKind;
  number: string;
  name: string;
  short_address: string;
  postal_code: string | null;
  max_weight_kg: number | null;
  schedule: WeeklySchedule | null;
  latitude: number | null;
  longitude: number | null;
}

function toPickupPoint(row: PointRow): PickupPoint {
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    name: row.name,
    shortAddress: row.short_address,
    postalCode: row.postal_code,
    maxWeightKg: row.max_weight_kg,
    schedule: row.schedule,
    latitude: row.latitude,
    longitude: row.longitude,
  };
}

/** `LIKE` pattern for values starting with `q`, in search-key form, wildcards escaped. */
function startsWith(q: string): string {
  return `${escapeLike(searchKey(q))}%`;
}

/** `LIKE` pattern for values with a word (after a space) starting with `q`. */
function wordStartsWith(q: string): string {
  return `% ${escapeLike(searchKey(q))}%`;
}

function escapeLike(value: string): string {
  return value.replaceAll(/[\\%_]/g, (char) => `\\${char}`);
}
