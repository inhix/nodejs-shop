import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { WAYBILL_DELAYED_MINUTES } from '@shop/contracts';
import type {
  AdminShipment,
  AttentionKind,
  BulkShipmentRequest,
  BulkShipmentResponse,
  CreateShipmentRequest,
  PrintWaybillsQuery,
  User,
  ShipmentStatus,
} from '@shop/contracts';
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { OrdersService } from '../orders/orders.service.js';
import type { OrderForShipment } from '../orders/orders.service.js';
import type { Attention } from '../platform/attention.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { LOCKER_LIMITS } from './locker-limits.js';
import {
  shipmentCancelled,
  shipmentFailed,
  shipmentNeedsCheck,
  shipmentRequested,
  shipmentReturned,
  shipmentWaybillCreated,
} from './shipping.events.js';
import { deliveryCities, pickupPoints, shipments } from './shipping.schema.js';
import {
  CARRIER_CALL_LIMIT_MS,
  SHIPPING_PROVIDER,
  ShippingProviderError,
} from './shipping-provider.js';
import type { CreatedWaybill, ShippingProvider } from './shipping-provider.js';
import { closableByStaff } from './tracking.js';
import { waybillDeletion } from './waybill-deletion.js';

/**
 * How long one claim lasts: the two provider calls (recipient, waybill) at their full limit,
 * retries included, plus a minute for our own queries. Every write after a call also checks the
 * claim is still ours, so a caller that overran it changes nothing.
 */
const CLAIM_SECONDS = (2 * CARRIER_CALL_LIMIT_MS) / 1000 + 60;

type Shipment = typeof shipments.$inferSelect;

/** A claimed shipment and the `claimed_until` this caller set: its proof of holding the claim. */
interface Claim {
  readonly shipment: Shipment;
  readonly until: Date;
}

/** What staff's lists say about an order's latest waybill (#438). */
export type LatestShipment = Pick<AdminShipment, 'status' | 'waybillNumber' | 'carrierStatus'>;

/** What staff can do about an order's waybill (#415). */
export interface ShipmentOptions {
  /** A live waybill, which also blocks cancelling the order (#251). */
  readonly live: boolean;
  readonly create: boolean;
  readonly delete: boolean;
  /** The parcel is lost or no longer tracked, so staff may close it (#433 R2). */
  readonly close: boolean;
}

/** What one attempt at Nova Poshta came to. */
export type ShipmentOutcome =
  /** The waybill exists (now, or already). */
  | 'created'
  /** Nova Poshta refused it; staff must look. */
  | 'failed'
  /** Nova Poshta could not be reached; the job tries again. */
  | 'queued'
  /** Nova Poshta may have created it without telling us: staff check, nothing is retried. */
  | 'needs_check'
  /** Someone else holds the claim right now. */
  | 'busy'
  /** Staff deleted it before it was created (#251): nothing to do. */
  | 'cancelled'
  /** The order is not being packed any more: the shipment was cancelled, no waybill asked for. */
  | 'order_not_ready';

/**
 * Waybills (#249, ADR 0020). Staff request one for an order being packed; the request calls Nova
 * Poshta at once (staff wait for the number) and falls back to the `shipping.create_waybill` job,
 * which the outbox event written with the shipment always starts. The request and the job each
 * claim the row before calling Nova Poshta, so at most one of them creates the waybill.
 */
@Injectable()
export class ShipmentsService {
  private readonly logger = new Logger(ShipmentsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SHIPPING_PROVIDER) private readonly provider: ShippingProvider | undefined,
  ) {}

  /**
   * Requests a waybill and tries to create it now. A live shipment already there is returned as
   * it is (a repeat). `created` says whether the waybill exists yet.
   */
  async request(
    orderId: string,
    parcel: CreateShipmentRequest,
    actor: User,
    requestId: string,
  ): Promise<{ shipment: AdminShipment; created: boolean }> {
    const { shipment, fresh } = await this.prepare(orderId, parcel, actor, requestId);
    if (!fresh) return { shipment: toAdmin(shipment), created: shipment.status === 'created' };
    const outcome = await this.process(shipment.id, { staffWaiting: true });
    if (outcome === 'order_not_ready') {
      throw creationRefused('order_not_ready_for_shipment');
    }
    const current = await this.byId(shipment.id);
    if (outcome === 'failed') {
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'carrier_refused',
        detail: 'Nova Poshta refused the waybill. Check the order and the parcel, then try again.',
        extensions: { errorCodes: current.errorCodes, shipment: toAdmin(current) },
      });
    }
    return { shipment: toAdmin(current), created: outcome === 'created' };
  }

  /**
   * Waybills for several packed orders (#251): each is queued for the job, which creates them
   * within Nova Poshta's rate limit. One refused order does not stop the others.
   */
  async bulk(
    request: BulkShipmentRequest,
    actor: User,
    requestId: string,
  ): Promise<BulkShipmentResponse> {
    if (this.provider?.canCreateWaybills !== true) throw notConfigured();
    const results: BulkShipmentResponse['results'] = [];
    // One at a time: each is a short transaction, and 50 at most.
    for (const { orderId, ...parcel } of request.shipments) {
      try {
        const { shipment } = await this.prepare(orderId, parcel, actor, requestId);
        results.push({ orderId, shipment: toAdmin(shipment), error: null });
      } catch (error) {
        if (!(error instanceof ProblemException)) throw error;
        results.push({
          orderId,
          shipment: null,
          error: { code: error.code ?? 'refused', detail: error.message },
        });
      }
    }
    this.logger.log(
      { actorId: actor.id, queued: results.filter((result) => result.error === null).length },
      'Bulk waybills requested',
    );
    return { results };
  }

  /**
   * Staff delete the order's live waybill (#251): a queued one is cancelled here (the job then
   * finds nothing); a created one is deleted at Nova Poshta first. The order may then get a new
   * shipment. Refused once the parcel is with Nova Poshta (`waybillDeletion`, #413), and when
   * `shipmentId`, the one staff saw, is not the live one any more (#477 V1).
   */
  async cancel(
    orderId: string,
    shipmentId: string,
    actor: User,
    requestId: string,
  ): Promise<AdminShipment> {
    const live = await this.live(orderId);
    if (live === undefined) {
      throw new ProblemException(HttpStatus.NOT_FOUND, {
        code: 'not_found',
        detail: 'This order has no waybill to delete.',
      });
    }
    if (live.id !== shipmentId) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'shipment_changed',
        detail: 'The order has another waybill by now. Load the order again and check that one.',
      });
    }
    const order = await this.orders.orderForShipment(orderId);
    if (order === undefined) throw notFound();
    const deletion = waybillDeletion(live.status, order.status, claimExpired(live));
    // An attempt that asked Nova Poshta for a waybill and never finished: staff first have to look
    // for it, so the shipment turns into `needs_check` instead, which they can then delete.
    if (live.status === 'creating' && (await this.markUnconfirmed(live.id))) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'waybill_unconfirmed',
        detail:
          'Nova Poshta may have made this waybill. Look for it in the Nova Poshta cabinet and delete it there, then delete it here again.',
      });
    }
    if (deletion === 'busy') {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'shipment_busy',
        detail: 'The waybill is being created right now. Try again in a minute.',
      });
    }
    if (deletion === 'refused') {
      this.logger.warn(
        { actorId: actor.id, orderId, reason: 'waybill_not_deletable', shipment: live.status },
        'Staff action refused',
      );
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'waybill_not_deletable',
        detail: 'The parcel was already handed to Nova Poshta, so its waybill cannot be deleted.',
        extensions: { errorCodes: [] },
      });
    }
    if (live.status === 'created') {
      const provider = this.provider;
      if (provider === undefined || live.waybillRef === null) throw notConfigured();
      try {
        await provider.deleteWaybill(live.waybillRef);
      } catch (error) {
        if (error instanceof ShippingProviderError && error.retryable) {
          throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
            code: 'carrier_unavailable',
            detail: 'Nova Poshta did not answer. Nothing changed; try again later.',
          });
        }
        if (error instanceof ShippingProviderError) {
          this.logger.warn(
            { actorId: actor.id, orderId, errorCodes: error.codes },
            'Staff action refused',
          );
          throw new ProblemException(HttpStatus.CONFLICT, {
            code: 'waybill_not_deletable',
            detail: 'Nova Poshta no longer lets this waybill be deleted (already processed).',
            extensions: { errorCodes: error.codes },
          });
        }
        throw error;
      }
    }
    const cancelled = await this.db.transaction(async (tx) => {
      // Only from the status just seen: a queued one the job claimed meanwhile is left alone.
      const [row] = await tx
        .update(shipments)
        .set({ status: 'cancelled', claimedUntil: null })
        .where(
          and(
            eq(shipments.id, live.id),
            live.status === 'creating'
              ? and(abandoned(), isNull(shipments.waybillCallAt))
              : eq(shipments.status, live.status),
          ),
        )
        .returning();
      if (row === undefined) return undefined;
      await this.audit.record(
        {
          action: 'shipment.cancelled',
          entityType: 'order',
          entityId: orderId,
          changes: { shipment: { from: live.status, to: 'cancelled' } },
        },
        { actorId: actor.id, requestId },
        tx,
      );
      await this.outbox.write(
        shipmentCancelled,
        {
          aggregateType: 'shipment',
          aggregateId: row.id,
          payload: { shipmentId: row.id, orderId },
        },
        tx,
      );
      return row;
    });
    if (cancelled === undefined) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'shipment_busy',
        detail: 'The waybill is being created right now. Try again in a minute.',
      });
    }
    this.logger.log({ orderId, actorId: actor.id }, 'Waybill cancelled by staff');
    return toAdmin(cancelled);
  }

  /**
   * Whether the order has a live waybill (queued, being created, or created): #251. The caller
   * holds the order's lock in `tx`, so none can appear before it commits.
   */
  async hasLiveShipment(orderId: string, tx: Transaction): Promise<boolean> {
    return (await this.live(orderId, tx)) !== undefined;
  }

  /**
   * What staff can do about the order's waybill right now (#415), by the checks `prepare` and
   * `cancel` make. Nova Poshta may still refuse a deletion: only it knows it took the parcel
   * since the last tracking.
   */
  async staffOptions(orderId: string): Promise<ShipmentOptions> {
    const [order, live] = await Promise.all([
      this.orders.orderForShipment(orderId),
      this.live(orderId),
    ]);
    if (order === undefined) return { live: false, create: false, delete: false, close: false };
    if (live === undefined) {
      const create =
        this.provider?.canCreateWaybills === true && creationRefusal(order) === undefined;
      return { live: false, create, delete: false, close: false };
    }
    return {
      live: true,
      create: false,
      delete:
        waybillDeletion(live.status, order.status, claimExpired(live)) === 'allowed' &&
        (live.status !== 'created' || this.provider !== undefined),
      close: closableByStaff(live),
    };
  }

  /**
   * The order's parcel, locked, when staff may close it by hand (#433 R2); undefined otherwise.
   * Call it before anything locks the order: tracking locks a shipment and then its order.
   */
  async lockParcelToClose(orderId: string, tx: Transaction): Promise<ClosableParcel | undefined> {
    const [row] = await tx.select().from(shipments).where(liveShipmentOf(orderId)).for('update');
    return row !== undefined && closableByStaff(row) ? row : undefined;
  }

  /**
   * Ends a parcel locked by `lockParcelToClose`, whose order has just been moved on. A lost one
   * stays `lost`: it never came back. `shipment.returned` drops a COD order's receipt draft.
   */
  async closeParcel(
    parcel: ClosableParcel,
    tx: Transaction,
  ): Promise<{ readonly from: ShipmentStatus; readonly to: ShipmentStatus }> {
    const { id: shipmentId, orderId, status: from } = parcel;
    const to = from === 'lost' ? 'lost' : 'returned';
    await tx.update(shipments).set({ status: to }).where(eq(shipments.id, shipmentId));
    await this.outbox.write(
      shipmentReturned,
      {
        aggregateType: 'shipment',
        aggregateId: shipmentId,
        payload: { shipmentId, orderId, carrierStatusCode: parcel.carrierStatusCode ?? '' },
      },
      tx,
    );
    return { from, to };
  }

  /**
   * Checks the order and parcel, then inserts a queued shipment with its outbox event and audit
   * row. A live shipment already there is returned instead (`fresh: false`).
   *
   * The order is locked first: cancelling it takes the same lock, so a cancelled order gets no
   * waybill and an order with one is not cancelled (#470 S2). Live shipments are read before the
   * insert, not found by its conflict: that would wait for tracking, which locks a shipment and
   * then its order.
   */
  private async prepare(
    orderId: string,
    parcel: CreateShipmentRequest,
    actor: User,
    requestId: string,
  ): Promise<{ shipment: Shipment; fresh: boolean }> {
    if (this.provider?.canCreateWaybills !== true) throw notConfigured();
    return this.db.transaction(async (tx) => {
      const order = await this.orders.orderForShipment(orderId, tx);
      if (order === undefined) throw notFound();
      const live = await this.live(orderId, tx);
      if (live !== undefined) return { shipment: live, fresh: false };
      const refusal = creationRefusal(order);
      if (refusal !== undefined) throw this.refused(refusal, order, actor);
      const { pickupPointId } = order;
      const point = pickupPointId === null ? undefined : await this.point(pickupPointId, tx);
      if (pickupPointId === null || point === undefined) {
        throw this.refused('order_without_pickup_point', order, actor);
      }
      const weightGrams = Math.round(parcel.weightKg * 1000);
      if (point.kind === 'locker') checkLockerLimits(parcel, weightGrams, order.totalAmount);

      const [shipment] = await tx
        .insert(shipments)
        .values({
          orderId,
          pickupPointId,
          carrier: this.carrier(),
          weightGrams,
          lengthCm: parcel.lengthCm,
          widthCm: parcel.widthCm,
          heightCm: parcel.heightCm,
          declaredValueAmount: order.totalAmount,
          codAmount: order.paymentMethod === 'cod' ? order.totalAmount : null,
          requestedBy: actor.id,
        })
        .returning();
      if (shipment === undefined) throw new Error('Insert returned no shipment');
      await this.outbox.write(
        shipmentRequested,
        {
          aggregateType: 'shipment',
          aggregateId: shipment.id,
          payload: { shipmentId: shipment.id, orderId },
        },
        tx,
      );
      await this.audit.record(
        {
          action: 'shipment.requested',
          entityType: 'order',
          entityId: orderId,
          changes: { shipment: { from: null, to: shipment.id } },
        },
        { actorId: actor.id, requestId },
        tx,
      );
      return { shipment, fresh: true };
    });
  }

  /**
   * One attempt at Nova Poshta for a shipment, by the request or the job: claim it, register the
   * recipient once, create the waybill, record the result. Idempotent: a created, failed or
   * unconfirmed shipment is left alone, and so is one whose last attempt asked for a waybill and
   * then died: Nova Poshta may hold it, so staff check. Every write after the claim holds only
   * while the claim is still this caller's (`claimed_until` as it set it). A refusal alerts staff
   * unless they are waiting for this answer.
   */
  async process(
    shipmentId: string,
    { staffWaiting = false }: { readonly staffWaiting?: boolean } = {},
  ): Promise<ShipmentOutcome> {
    const provider = this.provider;
    if (provider === undefined) throw notConfigured();
    const [claimed] = await this.db
      .update(shipments)
      .set({
        status: 'creating',
        // Whole milliseconds, so the value read back into a Date compares equal in `held`.
        claimedUntil: sql`date_trunc('milliseconds', now() + make_interval(secs => ${CLAIM_SECONDS}))`,
      })
      .where(and(eq(shipments.id, shipmentId), claimable()))
      .returning();
    if (claimed === undefined) {
      if (await this.markUnconfirmed(shipmentId)) return 'needs_check';
      const current = await this.byId(shipmentId);
      if (current.status === 'created') return 'created';
      if (current.status === 'failed') return 'failed';
      if (current.status === 'cancelled') return 'cancelled';
      if (current.status === 'needs_check') return 'needs_check';
      return 'busy';
    }
    // Set just above; the `shipments_claim_while_creating` check keeps it so.
    if (claimed.claimedUntil === null)
      throw new Error(`Shipment ${shipmentId} claimed without time`);
    const claim: Claim = { shipment: claimed, until: claimed.claimedUntil };
    const order = await this.orders.orderForShipment(claimed.orderId);
    const point = await this.point(claimed.pickupPointId);
    if (order === undefined || point === undefined) {
      throw new Error(`Shipment ${shipmentId} lost its order or pickup point`);
    }
    let step: 'recipient' | 'waybill' = 'recipient';
    let waybill: CreatedWaybill;
    try {
      let recipient =
        claimed.recipientRef !== null && claimed.recipientContactRef !== null
          ? { recipientRef: claimed.recipientRef, contactRef: claimed.recipientContactRef }
          : undefined;
      if (recipient === undefined) {
        recipient = await provider.createRecipient({
          lastName: order.lastName,
          firstName: order.firstName,
          paternalName: order.paternalName,
          phone: order.phone,
        });
        // Kept at once: a retry after a waybill failure must not register the person again.
        const kept = await this.db
          .update(shipments)
          .set({ recipientRef: recipient.recipientRef, recipientContactRef: recipient.contactRef })
          .where(held(claim))
          .returning({ id: shipments.id });
        if (kept.length === 0) return this.claimLost(claim, 'before creating the waybill');
      }
      // Checked once more: a bulk request may have waited here for minutes, and a waybill for an
      // order cancelled meanwhile would send its parcel (#470 S2).
      const now = await this.orders.orderForShipment(order.id);
      if (now?.status !== 'fulfilling') return await this.dropShipment(claim);
      // Kept before the call: if this process dies during it, or the result cannot be saved, no
      // later attempt asks for a second waybill.
      const marked = await this.db
        .update(shipments)
        .set({ waybillCallAt: sql`now()` })
        .where(held(claim))
        .returning({ id: shipments.id });
      if (marked.length === 0) return this.claimLost(claim, 'before creating the waybill');
      step = 'waybill';
      waybill = await provider.createWaybill({
        recipient,
        recipientPhone: order.phone,
        cityRef: point.cityRef,
        pointRef: point.providerRef,
        toLocker: point.kind === 'locker',
        description: `Замовлення №${String(order.number)}`,
        declaredValue: claimed.declaredValueAmount,
        codAmount: claimed.codAmount,
        weightGrams: claimed.weightGrams,
        lengthCm: claimed.lengthCm,
        widthCm: claimed.widthCm,
        heightCm: claimed.heightCm,
        sendDate: new Date(),
      });
    } catch (error) {
      return this.recordFailure(claim, step, error, staffWaiting);
    }
    try {
      return await this.recordCreated(claim, waybill);
    } catch (error) {
      // The row still says the call was made, so staff will be asked to check; this is the only
      // place that knows the number.
      this.logger.error(
        { shipmentId, orderId: claimed.orderId, waybillNumber: waybill.number, err: error },
        'Waybill created at Nova Poshta but not saved',
      );
      throw error;
    }
  }

  /** The order stopped being packed before its waybill was asked for: the shipment ends here. */
  private async dropShipment(claim: Claim): Promise<ShipmentOutcome> {
    const { id: shipmentId, orderId } = claim.shipment;
    const dropped = await this.db.transaction(async (tx) => {
      const rows = await tx
        .update(shipments)
        .set({ status: 'cancelled', claimedUntil: null })
        .where(held(claim))
        .returning({ id: shipments.id });
      if (rows.length === 0) return false;
      const payload = { shipmentId, orderId };
      await this.outbox.write(
        shipmentCancelled,
        { aggregateType: 'shipment', aggregateId: shipmentId, payload },
        tx,
      );
      return true;
    });
    if (!dropped) return this.claimLost(claim, 'before creating the waybill');
    this.logger.warn({ shipmentId, orderId }, 'Order no longer being packed: waybill not created');
    return 'order_not_ready';
  }

  /**
   * A shipment whose claim ran out after Nova Poshta was asked for its waybill becomes
   * `needs_check`, and staff are alerted. False when it is not such a shipment.
   */
  private async markUnconfirmed(shipmentId: string): Promise<boolean> {
    const row = await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(shipments)
        .set({ status: 'needs_check', claimedUntil: null })
        .where(and(eq(shipments.id, shipmentId), abandoned(), isNotNull(shipments.waybillCallAt)))
        .returning({ orderId: shipments.orderId });
      if (updated === undefined) return undefined;
      await this.outbox.write(
        shipmentNeedsCheck,
        {
          aggregateType: 'shipment',
          aggregateId: shipmentId,
          payload: {
            shipmentId,
            orderId: updated.orderId,
            reason: 'outcome_unknown',
            waybillNumber: null,
          },
        },
        tx,
      );
      return updated;
    });
    if (row === undefined) return false;
    this.logger.error(
      { shipmentId, orderId: row.orderId },
      'Waybill outcome unknown: the attempt that asked for it never finished; staff alerted',
    );
    return true;
  }

  private async recordCreated(claim: Claim, waybill: CreatedWaybill): Promise<ShipmentOutcome> {
    const { id: shipmentId, orderId } = claim.shipment;
    const row = await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(shipments)
        .set({
          status: 'created',
          claimedUntil: null,
          waybillRef: waybill.ref,
          waybillNumber: waybill.number,
          deliveryCostAmount: waybill.deliveryCost,
          estimatedDeliveryDate: waybill.estimatedDeliveryDate,
          errorCodes: [],
        })
        .where(held(claim))
        .returning({ id: shipments.id });
      if (updated !== undefined) {
        await this.outbox.write(
          shipmentWaybillCreated,
          { aggregateType: 'shipment', aggregateId: shipmentId, payload: { shipmentId, orderId } },
          tx,
        );
      }
      return updated;
    });
    if (row !== undefined) {
      this.logger.log({ shipmentId, orderId }, 'Waybill created');
      return 'created';
    }
    // The claim ran out while Nova Poshta worked. This waybill exists there, so it is never
    // dropped silently: it is logged and staff are told its number. Usually the row became
    // `needs_check` meanwhile and staff are already looking for it; the row stays as they saw it.
    const { status } = await this.byId(shipmentId);
    await this.outbox.write(
      shipmentNeedsCheck,
      {
        aggregateType: 'shipment',
        aggregateId: shipmentId,
        payload: {
          shipmentId,
          orderId,
          reason: status === 'needs_check' ? 'outcome_unknown' : 'claim_lost',
          waybillNumber: waybill.number,
        },
      },
      this.db,
    );
    this.logger.error(
      { shipmentId, orderId, waybillNumber: waybill.number },
      'Waybill created after the claim ran out; staff alerted',
    );
    return 'busy';
  }

  private async recordFailure(
    claim: Claim,
    step: 'recipient' | 'waybill',
    error: unknown,
    staffWaiting: boolean,
  ): Promise<ShipmentOutcome> {
    const { id: shipmentId, orderId } = claim.shipment;
    if (error instanceof ShippingProviderError && !error.retryable) {
      const row = await this.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(shipments)
          .set({ status: 'failed', claimedUntil: null, errorCodes: [...error.codes] })
          .where(held(claim))
          .returning({ id: shipments.id });
        if (updated !== undefined && !staffWaiting) {
          const payload = { shipmentId, orderId, reason: 'refused' as const };
          await this.outbox.write(
            shipmentFailed,
            { aggregateType: 'shipment', aggregateId: shipmentId, payload },
            tx,
          );
        }
        return updated;
      });
      if (row === undefined) return this.claimLost(claim, 'after Nova Poshta refused');
      this.logger.error(
        { shipmentId, orderId, errorCodes: error.codes },
        'Nova Poshta refused a waybill',
      );
      return 'failed';
    }
    if (error instanceof ShippingProviderError && error.outcomeUnknown && step === 'waybill') {
      // Nova Poshta may have created the waybill (ADR 0020): its docs give no way to find it by a
      // reference of ours, so nothing calls it again; staff check the cabinet.
      const row = await this.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(shipments)
          .set({ status: 'needs_check', claimedUntil: null })
          .where(held(claim))
          .returning({ id: shipments.id });
        await this.outbox.write(
          shipmentNeedsCheck,
          {
            aggregateType: 'shipment',
            aggregateId: shipmentId,
            payload: { shipmentId, orderId, reason: 'outcome_unknown', waybillNumber: null },
          },
          tx,
        );
        return updated;
      });
      this.logger.error(
        { shipmentId, orderId, err: error, claimHeld: row !== undefined },
        'Waybill outcome unknown: Nova Poshta did not answer the create call; staff alerted',
      );
      return row === undefined ? 'busy' : 'needs_check';
    }
    // Unreachable or overloaded, and surely nothing created: hand it back for the job.
    const [row] = await this.db
      .update(shipments)
      .set({ status: 'queued', claimedUntil: null, waybillCallAt: null })
      .where(held(claim))
      .returning({ id: shipments.id });
    if (row === undefined) return this.claimLost(claim, 'after Nova Poshta did not answer');
    this.logger.warn({ shipmentId, err: error }, 'Waybill queued: Nova Poshta did not answer');
    return 'queued';
  }

  /** Another attempt holds the row now: this one records nothing and leaves it to that one. */
  private claimLost(claim: Claim, when: string): ShipmentOutcome {
    this.logger.warn(
      { shipmentId: claim.shipment.id, orderId: claim.shipment.orderId },
      `Waybill claim ran out ${when}; left to the attempt that holds it`,
    );
    return 'busy';
  }

  /** A waybill's number and COD amount, for its COD receipt draft (#303); undefined if none. */
  async waybillForReceipt(shipmentId: string): Promise<WaybillForReceipt | undefined> {
    const [row] = await this.db
      .select({
        orderId: shipments.orderId,
        status: shipments.status,
        waybillNumber: shipments.waybillNumber,
        codAmount: shipments.codAmount,
        createdAt: shipments.createdAt,
      })
      .from(shipments)
      .where(eq(shipments.id, shipmentId));
    if (row?.waybillNumber == null) return undefined;
    return { ...row, waybillNumber: row.waybillNumber };
  }

  /**
   * What Nova Poshta prints for these orders' waybills (#440). All or nothing: with a part of them,
   * staff would find out at the branch which parcel has no label.
   */
  async print({ orderId: orderIds, format }: PrintWaybillsQuery): Promise<Buffer> {
    const provider = this.provider;
    if (provider === undefined) throw notConfigured();
    const latest = await this.latestForOrders(orderIds);
    const numberOf = (orderId: string) => {
      const shipment = latest.get(orderId);
      return shipment?.status === 'created' ? shipment.waybillNumber : null;
    };
    const refused = orderIds.filter((orderId) => numberOf(orderId) === null);
    if (refused.length > 0) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'waybill_not_printable',
        detail: 'Some orders have no waybill, or their parcel is already with Nova Poshta.',
        extensions: { orderIds: refused },
      });
    }
    try {
      return await provider.printWaybills(
        orderIds.flatMap((orderId) => numberOf(orderId) ?? []),
        format,
      );
    } catch (error) {
      if (!(error instanceof ShippingProviderError)) throw error;
      this.logger.warn({ format, orders: orderIds.length, reason: error.message }, 'Not printed');
      throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'carrier_unavailable',
        detail: 'Nova Poshta sent nothing to print. Try again later.',
      });
    }
  }

  /** The order's latest shipment, for the staff order view; null before any. */
  async shipmentForOrder(orderId: string): Promise<AdminShipment | null> {
    const [row] = await this.db
      .select()
      .from(shipments)
      .where(eq(shipments.orderId, orderId))
      .orderBy(desc(shipments.createdAt), desc(shipments.id))
      .limit(1);
    return row === undefined ? null : toAdmin(row);
  }

  /** The latest waybill of each of these orders that has one, for staff's lists (#438). */
  async latestForOrders(orderIds: readonly string[]): Promise<ReadonlyMap<string, LatestShipment>> {
    if (orderIds.length === 0) return new Map();
    const rows = await this.db
      .selectDistinctOn([shipments.orderId], {
        orderId: shipments.orderId,
        status: shipments.status,
        waybillNumber: shipments.waybillNumber,
        carrierStatus: shipments.carrierStatus,
      })
      .from(shipments)
      .where(inArray(shipments.orderId, [...orderIds]))
      .orderBy(shipments.orderId, desc(shipments.createdAt), desc(shipments.id));
    return new Map(rows.map(({ orderId, ...latest }) => [orderId, latest]));
  }

  /**
   * Waybills that wait for a person (#477 V3, V24). Orders being packed or on their way are few, so
   * each one's latest waybill is looked at. A waybill of a cancelled order is found from the other
   * side, among the waybills being tracked: cancelled orders only grow in number.
   */
  async needingStaff(): Promise<Attention[]> {
    const columns = {
      id: shipments.id,
      orderId: shipments.orderId,
      status: shipments.status,
      createdAt: shipments.createdAt,
      updatedAt: shipments.updatedAt,
      trackingStoppedAt: shipments.trackingStoppedAt,
    };
    const open = await this.orders.allIdsInStatuses(['fulfilling', 'shipped']);
    const [latest, tracked] = await Promise.all([
      this.db
        .selectDistinctOn([shipments.orderId], columns)
        .from(shipments)
        .where(inArray(shipments.orderId, open))
        .orderBy(shipments.orderId, desc(shipments.createdAt), desc(shipments.id)),
      this.db
        .select(columns)
        .from(shipments)
        .where(
          and(
            inArray(shipments.status, ['created', 'in_transit', 'arrived']),
            isNull(shipments.trackingStoppedAt),
          ),
        ),
    ]);
    const cancelled = new Set(
      await this.orders.allIdsInStatuses(
        ['cancelled', 'refund_pending', 'refunded'],
        tracked.map((row) => row.orderId),
      ),
    );
    const item = (row: (typeof latest)[number], kind: AttentionKind, since: Date): Attention => ({
      id: row.id,
      kind,
      orderId: row.orderId,
      since,
      amount: null,
    });
    return [
      ...latest.flatMap((row) => {
        if (row.status !== 'lost' && row.trackingStoppedAt !== null && closableByStaff(row)) {
          return [item(row, 'parcel_untracked', row.trackingStoppedAt)];
        }
        const kind = waitingFor(row);
        if (kind === undefined) return [];
        // Every try at a delayed one writes the row; the other statuses are not written again.
        return [item(row, kind, kind === 'waybill_delayed' ? row.createdAt : row.updatedAt)];
      }),
      // Tracking writes these all the time.
      ...tracked
        .filter((row) => cancelled.has(row.orderId))
        .map((row) => item(row, 'waybill_of_cancelled', row.createdAt)),
    ];
  }

  private async live(
    orderId: string,
    db: Database | Transaction = this.db,
  ): Promise<Shipment | undefined> {
    const [row] = await db.select().from(shipments).where(liveShipmentOf(orderId));
    return row;
  }

  private async byId(shipmentId: string): Promise<Shipment> {
    const [row] = await this.db.select().from(shipments).where(eq(shipments.id, shipmentId));
    if (row === undefined) throw new Error(`No shipment ${shipmentId}`);
    return row;
  }

  private async point(pointId: string, db: Database | Transaction = this.db) {
    const [row] = await db
      .select({
        providerRef: pickupPoints.providerRef,
        kind: pickupPoints.kind,
        cityRef: deliveryCities.providerRef,
      })
      .from(pickupPoints)
      .innerJoin(deliveryCities, eq(deliveryCities.id, pickupPoints.cityId))
      .where(eq(pickupPoints.id, pointId));
    return row;
  }

  private carrier(): ShippingProvider['carrier'] {
    if (this.provider === undefined) throw notConfigured();
    return this.provider.carrier;
  }

  /** Logs a refused staff request (who, which order, why), then returns its 409. */
  private refused(code: CreationRefusal, order: OrderForShipment, actor: User): ProblemException {
    this.logger.warn(
      { actorId: actor.id, orderId: order.id, reason: code },
      'Staff action refused',
    );
    return creationRefused(code);
  }
}

/** A parcel staff may close, locked by the caller's transaction. */
export type ClosableParcel = Pick<Shipment, 'id' | 'orderId' | 'status' | 'carrierStatusCode'>;

/** The order's one live shipment: failed and cancelled ones are only records. */
const liveShipmentOf = (orderId: string) =>
  and(eq(shipments.orderId, orderId), sql`${shipments.status} NOT IN ('failed', 'cancelled')`);

type CreationRefusal = 'order_not_ready_for_shipment' | 'order_without_pickup_point';

const creationRefused = (code: CreationRefusal) =>
  new ProblemException(HttpStatus.CONFLICT, {
    code,
    detail:
      code === 'order_not_ready_for_shipment'
        ? 'Start fulfilment first: a waybill is made for an order being packed.'
        : 'This order has no pickup point (placed before they were required).',
  });

/** What an open order's latest waybill needs from staff by its status; undefined when nothing. */
function waitingFor({
  status,
  createdAt,
}: Pick<Shipment, 'status' | 'createdAt'>): AttentionKind | undefined {
  switch (status) {
    case 'failed':
      return 'waybill_failed';
    case 'needs_check':
      return 'waybill_needs_check';
    case 'lost':
      return 'waybill_lost';
    case 'queued':
    case 'creating':
      return createdAt.getTime() < Date.now() - WAYBILL_DELAYED_MINUTES * 60_000
        ? 'waybill_delayed'
        : undefined;
    case 'created':
    case 'cancelled':
    case 'in_transit':
    case 'arrived':
    case 'delivered':
    case 'returning':
    case 'returned':
      return undefined;
  }
}

/** Whether the attempt creating it ran out of time. The write that follows checks it again. */
function claimExpired(shipment: Shipment): boolean {
  return shipment.claimedUntil !== null && shipment.claimedUntil.getTime() < Date.now();
}

/** Why the order cannot get a waybill as it is; undefined when it can. */
function creationRefusal(order: OrderForShipment): CreationRefusal | undefined {
  if (order.status !== 'fulfilling') return 'order_not_ready_for_shipment';
  if (order.pickupPointId === null) return 'order_without_pickup_point';
  return undefined;
}

/** The row is `creating` under a claim that ran out: its attempt died or overran. */
export function abandoned() {
  return and(eq(shipments.status, 'creating'), lt(shipments.claimedUntil, sql`now()`));
}

/** Nobody works on the row and Nova Poshta surely holds no waybill for it: safe to try or end. */
export function claimable() {
  return or(eq(shipments.status, 'queued'), and(abandoned(), isNull(shipments.waybillCallAt)));
}

/** The row is still `creating` under this caller's claim. */
function held(claim: Claim) {
  return and(
    eq(shipments.id, claim.shipment.id),
    eq(shipments.status, 'creating'),
    eq(shipments.claimedUntil, claim.until),
  );
}

/** Nova Poshta's locker limits, before anything is sent (400). */
function checkLockerLimits(
  parcel: CreateShipmentRequest,
  weightGrams: number,
  declaredValue: number,
): void {
  const sorted = [parcel.lengthCm, parcel.widthCm, parcel.heightCm].sort((a, b) => a - b);
  const fits = sorted.every(
    (size, index) => size <= (LOCKER_LIMITS.sortedDimensionsCm[index] ?? 0),
  );
  if (!fits || weightGrams > LOCKER_LIMITS.weightGrams) {
    throw new ProblemException(HttpStatus.BAD_REQUEST, {
      code: 'parcel_too_large_for_locker',
      detail: 'A locker takes parcels up to 40 × 60 × 30 cm and 20 kg.',
    });
  }
  if (declaredValue > LOCKER_LIMITS.declaredValue) {
    throw new ProblemException(HttpStatus.BAD_REQUEST, {
      code: 'order_too_valuable_for_locker',
      detail: 'A locker parcel may be worth up to 29,000 UAH.',
    });
  }
}

export interface WaybillForReceipt {
  readonly orderId: string;
  readonly status: ShipmentStatus;
  readonly waybillNumber: string;
  /** Kopiykas Nova Poshta collects (payment control); null for a card order. */
  readonly codAmount: number | null;
  /** When the waybill was asked for: COD drafts are looked up from then. */
  readonly createdAt: Date;
}

export function toAdmin(row: Shipment): AdminShipment {
  return {
    id: row.id,
    carrier: row.carrier,
    status: row.status,
    waybillNumber: row.waybillNumber,
    deliveryCost:
      row.deliveryCostAmount === null ? null : { amount: row.deliveryCostAmount, currency: 'UAH' },
    estimatedDeliveryDate: row.estimatedDeliveryDate,
    weightKg: row.weightGrams / 1000,
    lengthCm: row.lengthCm,
    widthCm: row.widthCm,
    heightCm: row.heightCm,
    errorCodes: row.errorCodes,
    returnWaybillNumber: row.returnWaybillNumber,
    carrierStatus: row.carrierStatus,
    lastTrackedAt: row.lastTrackedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const notFound = () =>
  new ProblemException(HttpStatus.NOT_FOUND, { code: 'not_found', detail: 'No such order.' });

const notConfigured = () =>
  new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
    code: 'shipping_not_configured',
    detail: 'Nova Poshta is not set up for this shop (API key and sender).',
  });
