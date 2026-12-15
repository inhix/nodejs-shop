import { Inject, Injectable } from '@nestjs/common';
import type { DeliverySnapshot, PickupPointKind } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor } from '../database/drizzle.js';
import { deliveryCities, pickupPoints } from './shipping.schema.js';

/** An active pickup point as an order needs it (#245). */
export interface OrderPickupPoint {
  readonly id: string;
  readonly kind: PickupPointKind;
  readonly snapshot: DeliverySnapshot;
}

/**
 * What other modules may ask the shipping module (ADR 0001): checkout reads pickup points here,
 * never from shipping's tables.
 */
@Injectable()
export class ShippingService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /**
   * The point if customers can pick it now (active, in an active city), with the snapshot the
   * order keeps; undefined otherwise. Inside checkout's transaction the row is share-locked, so
   * the nightly sync cannot close it between this read and the order insert.
   */
  async pointForOrder(
    pointId: string,
    executor: DbExecutor = this.db,
  ): Promise<OrderPickupPoint | undefined> {
    const [row] = await executor
      .select({
        id: pickupPoints.id,
        kind: pickupPoints.kind,
        carrier: pickupPoints.carrier,
        number: pickupPoints.number,
        name: pickupPoints.name,
        shortAddress: pickupPoints.shortAddress,
        city: deliveryCities.name,
        region: deliveryCities.region,
      })
      .from(pickupPoints)
      .innerJoin(deliveryCities, eq(deliveryCities.id, pickupPoints.cityId))
      .where(
        and(
          eq(pickupPoints.id, pointId),
          eq(pickupPoints.isActive, true),
          eq(deliveryCities.isActive, true),
        ),
      )
      .for('share', { of: pickupPoints });
    // An active point always has a kind (CHECK `pickup_points_active_has_kind`).
    if (row?.kind === undefined || row.kind === null) return undefined;
    return {
      id: row.id,
      kind: row.kind,
      snapshot: {
        carrier: row.carrier,
        kind: row.kind,
        number: row.number,
        name: row.name,
        shortAddress: row.shortAddress,
        city: row.city,
        region: row.region,
      },
    };
  }
}
