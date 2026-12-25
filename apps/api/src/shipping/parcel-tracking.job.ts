import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ShipmentStatus } from '@shop/contracts';
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OrdersService } from '../orders/orders.service.js';
import type { OrderEvent } from '../orders/order-state-machine.js';
import { PaymentsService } from '../payments/payments.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { TRACKING_BATCH } from './nova-poshta/nova-poshta.provider.js';
import {
  shipmentAccepted,
  shipmentArrived,
  shipmentCancelled,
  shipmentDelivered,
  shipmentLost,
  shipmentReturned,
  shipmentReturning,
  shipmentTrackingStopped,
} from './shipping.events.js';
import type { TrackingStoppedEventPayload } from './shipping.events.js';
import { shipments } from './shipping.schema.js';
import { SHIPPING_PROVIDER } from './shipping-provider.js';
import type { ShippingProvider, TrackedParcel } from './shipping-provider.js';
import {
  ACCEPTED_STATUSES,
  outboundStatus,
  returnStatus,
  TRACKED_STATUSES,
  waybillGone,
} from './tracking.js';

/** Shipments one run checks: five calls to Nova Poshta. */
export const TRACKING_RUN_LIMIT = 500;

/** An unfinished parcel older than this stops being tracked; staff take over (decision 4). */
export const TRACKING_GIVE_UP_DAYS = 60;

type Shipment = typeof shipments.$inferSelect;

/** The outbox event each status writes when a shipment reaches it. */
const STATUS_EVENTS = {
  in_transit: shipmentAccepted,
  arrived: shipmentArrived,
  delivered: shipmentDelivered,
  returning: shipmentReturning,
  returned: shipmentReturned,
  lost: shipmentLost,
} as const;

export interface TrackingRunResult {
  readonly checked: number;
  readonly changed: number;
  readonly stopped: number;
}

/**
 * Follows parcels at Nova Poshta every 2 hours (#253, ADR 0020) and moves their orders along
 * (ADR 0011): accepted or lost → `shipped` (stock consumed), collected → `delivered` (a COD payment
 * collected), back with the shop → `returned` (COD) or `refund_pending` (card). Each change is
 * one transaction through the owning modules' services, with a `shipment.*` outbox event.
 *
 * Idempotent: a repeated status changes nothing, and order events already applied are skipped.
 * A refused parcel travels back on a new waybill, which is tracked until it is received.
 *
 * A parcel that cannot be followed to its end (lost, its waybill gone, or unfinished after 60
 * days) alerts staff, who then close it by hand (#433 R2).
 */
@Injectable()
export class ParcelTrackingJob implements JobHandler<Record<string, never>> {
  readonly queue = 'shipping';
  readonly name = 'shipping.track_parcels';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '0 */2 * * *', tz: 'Europe/Kyiv' };

  private readonly logger = new Logger(ParcelTrackingJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SHIPPING_PROVIDER) private readonly provider: ShippingProvider | undefined,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  async handle(): Promise<void> {
    await this.run();
  }

  async run(): Promise<TrackingRunResult> {
    const provider = this.provider;
    if (provider === undefined) return { checked: 0, changed: 0, stopped: 0 };
    const stopped = await this.giveUpOnOld();
    const due = await this.db
      .select()
      .from(shipments)
      .where(
        and(inArray(shipments.status, [...TRACKED_STATUSES]), isNull(shipments.trackingStoppedAt)),
      )
      .orderBy(sql`${shipments.lastTrackedAt} ASC NULLS FIRST`, asc(shipments.id))
      .limit(TRACKING_RUN_LIMIT);

    let changed = 0;
    let failedParcels = 0;
    let failedCalls = 0;
    let cause: unknown;
    for (let start = 0; start < due.length; start += TRACKING_BATCH) {
      const batch = due.slice(start, start + TRACKING_BATCH);
      let parcels: ReadonlyMap<string, TrackedParcel>;
      try {
        const answer = await provider.track(batch.map(trackedNumber));
        parcels = new Map(answer.map((parcel) => [parcel.number, parcel]));
      } catch (error) {
        this.logger.error({ parcels: batch.length, err: error }, 'Nova Poshta did not track them');
        failedCalls += 1;
        cause ??= error;
        continue;
      }
      for (const shipment of batch) {
        try {
          if (await this.apply(shipment, parcels.get(trackedNumber(shipment)))) changed += 1;
        } catch (error) {
          this.logger.error({ shipmentId: shipment.id, err: error }, 'Could not track a parcel');
          failedParcels += 1;
          cause ??= error;
          // To the back of the line. With the database down this fails too, and ends the run.
          await this.markTracked(shipment.id, this.db);
        }
      }
    }
    if (due.length > 0 || stopped > 0) {
      this.logger.log({ checked: due.length, changed, stopped }, 'Tracked parcels');
    }
    // Only now, so one that always fails never stops those behind it (#470 S9). The job tries again,
    // and a failed job alerts staff.
    if (failedParcels + failedCalls > 0) {
      throw new Error(
        `Tracking failed for ${String(failedParcels)} parcels and ${String(failedCalls)} calls`,
        { cause },
      );
    }
    return { checked: due.length, changed, stopped };
  }

  /** One parcel's news, in one transaction. True when the shipment's status changed. */
  private async apply(seen: Shipment, parcel: TrackedParcel | undefined): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [shipment] = await tx
        .select()
        .from(shipments)
        .where(eq(shipments.id, seen.id))
        .for('update');
      // Changed meanwhile (staff deleted it, another run): the next run sees it as it is.
      if (shipment?.status !== seen.status || shipment.trackingStoppedAt !== null) return false;
      if (parcel === undefined) {
        await this.markTracked(seen.id, tx);
        return false;
      }
      const onReturnLeg = shipment.status === 'returning' && shipment.returnWaybillNumber !== null;
      // Only once Nova Poshta has the parcel: before that, a deleted waybill is just cancelled.
      const gone =
        ACCEPTED_STATUSES.has(shipment.status) &&
        waybillGone(parcel.statusCode, shipment.carrierStatusCode);
      const next = gone
        ? shipment.status
        : onReturnLeg
          ? returnStatus(parcel.statusCode)
          : outboundStatus(parcel.statusCode);
      if (next === 'unknown') {
        this.logger.warn(
          { shipmentId: shipment.id, statusCode: parcel.statusCode },
          'Unknown Nova Poshta tracking code; status kept',
        );
      }
      const status: ShipmentStatus = next === 'unknown' ? shipment.status : next;
      const returnWaybillNumber =
        status === 'returning' && !onReturnLeg ? parcel.basisNumber : shipment.returnWaybillNumber;
      this.reportFollowOn(shipment, status, parcel, returnWaybillNumber);
      await tx
        .update(shipments)
        .set({
          status,
          carrierStatusCode: parcel.statusCode,
          carrierStatus: parcel.status,
          lastTrackedAt: sql`now()`,
          returnWaybillNumber,
          ...(gone && { trackingStoppedAt: sql`now()` }),
        })
        .where(eq(shipments.id, shipment.id));
      if (gone) await this.trackingStopped(shipment, 'waybill_gone', tx);
      if (status === shipment.status) return false;

      await this.moveOrder(shipment, status, tx);
      if (status === 'cancelled') {
        this.logger.warn({ shipmentId: shipment.id }, 'Waybill deleted outside the shop');
        // The same event as a cancellation by staff: the COD receipt draft goes (#423 M11).
        await this.outbox.write(
          shipmentCancelled,
          {
            aggregateType: 'shipment',
            aggregateId: shipment.id,
            payload: { shipmentId: shipment.id, orderId: shipment.orderId },
          },
          tx,
        );
      }
      if (status === 'lost') {
        this.logger.error({ shipmentId: shipment.id, orderId: shipment.orderId }, 'Parcel lost');
      }
      const event =
        status in STATUS_EVENTS ? STATUS_EVENTS[status as keyof typeof STATUS_EVENTS] : undefined;
      if (event !== undefined) {
        await this.outbox.write(
          event,
          {
            aggregateType: 'shipment',
            aggregateId: shipment.id,
            payload: {
              shipmentId: shipment.id,
              orderId: shipment.orderId,
              carrierStatusCode: parcel.statusCode,
            },
          },
          tx,
        );
      }
      return true;
    });
  }

  private async markTracked(shipmentId: string, db: Database | Transaction): Promise<void> {
    await db
      .update(shipments)
      .set({ lastTrackedAt: sql`now()` })
      .where(eq(shipments.id, shipmentId));
  }

  /**
   * A waybill made from this one that is not its return, e.g. after the customer redirected the
   * parcel. Whether Nova Poshta does that is not documented, so its number is only logged and not
   * followed (#470 Q3); until it is, such a parcel may never be seen collected.
   */
  private reportFollowOn(
    shipment: Shipment,
    status: ShipmentStatus,
    parcel: TrackedParcel,
    returnWaybillNumber: string | null,
  ): void {
    const finished = status === 'delivered' || status === 'returned';
    if (parcel.basisNumber === null || parcel.basisNumber === returnWaybillNumber || finished) {
      return;
    }
    this.logger.warn(
      {
        shipmentId: shipment.id,
        orderId: shipment.orderId,
        statusCode: parcel.statusCode,
        followOnWaybillNumber: parcel.basisNumber,
      },
      'Nova Poshta made another waybill from this one; it is not tracked',
    );
  }

  /** Staff take over a parcel tracking has just given up on: one event, one alert. */
  private async trackingStopped(
    { id: shipmentId, orderId }: Pick<Shipment, 'id' | 'orderId'>,
    reason: TrackingStoppedEventPayload['reason'],
    tx: Transaction,
  ): Promise<void> {
    await this.outbox.write(
      shipmentTrackingStopped,
      {
        aggregateType: 'shipment',
        aggregateId: shipmentId,
        payload: { shipmentId, orderId, reason },
      },
      tx,
    );
    this.logger.error({ shipmentId, orderId, reason }, 'Tracking stopped: parcel unfinished');
  }

  /**
   * The order follows its parcel (ADR 0011). A missed step is applied first: a parcel first seen
   * already collected, or already lost, was accepted too. A lost one's order waits, `shipped`, until
   * staff close the parcel.
   */
  private async moveOrder(
    shipment: Shipment,
    status: ShipmentStatus,
    tx: Transaction,
  ): Promise<void> {
    if (ACCEPTED_STATUSES.has(status)) {
      const accepted = await this.event(shipment, { type: 'parcel_accepted', actor: 'system' }, tx);
      if (accepted) await this.inventory.consume(shipment.orderId, tx);
    }
    if (status === 'delivered') {
      await this.event(shipment, { type: 'parcel_delivered', actor: 'system' }, tx);
      await this.payments.markCodCollected(shipment.orderId, tx);
    }
    if (status === 'returned') {
      await this.event(shipment, { type: 'parcel_returned', actor: 'system' }, tx);
    }
  }

  /**
   * Applies an order event; true when it moved the order. An accepted parcel's order is usually
   * `shipped` already; any other refusal means the parcel and its order disagree (#470 S2).
   */
  private async event(shipment: Shipment, event: OrderEvent, tx: Transaction): Promise<boolean> {
    const result = await this.orders.applyEvent(shipment.orderId, event, null, tx);
    if (result.ok) return true;
    const orderStatus = result.error.kind === 'not_found' ? undefined : result.error.status;
    if (event.type !== 'parcel_accepted' || orderStatus !== 'shipped') {
      this.logger.error(
        {
          shipmentId: shipment.id,
          orderId: shipment.orderId,
          event: event.type,
          error: result.error.kind,
          orderStatus,
        },
        'Tracking could not move the order',
      );
    }
    return false;
  }

  /** Unfinished parcels older than 60 days stop being tracked (decision 4). */
  private async giveUpOnOld(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const old = await tx
        .update(shipments)
        .set({ trackingStoppedAt: sql`now()` })
        .where(
          and(
            inArray(shipments.status, [...TRACKED_STATUSES]),
            isNull(shipments.trackingStoppedAt),
            lt(shipments.createdAt, sql`now() - make_interval(days => ${TRACKING_GIVE_UP_DAYS})`),
          ),
        )
        .returning({ id: shipments.id, orderId: shipments.orderId });
      for (const row of old) await this.trackingStopped(row, 'too_long', tx);
      return old.length;
    });
  }
}

/** The waybill to ask about: the return one once the parcel is on its way back. */
function trackedNumber(shipment: Shipment): string {
  if (shipment.status === 'returning' && shipment.returnWaybillNumber !== null) {
    return shipment.returnWaybillNumber;
  }
  // Tracked statuses all have a waybill (CHECK shipments_created_has_waybill).
  return shipment.waybillNumber ?? '';
}
