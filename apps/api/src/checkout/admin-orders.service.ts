import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  AdminOrder,
  AdminOrderList,
  AdminOrderListQuery,
  OrderProblemFilter,
  OrderStatus,
  RecordReceiptRequest,
  RecordRefundRequest,
  ShipmentStatus,
  User,
  WaybillFilter,
} from '@shop/contracts';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { staffMay } from '../orders/order-state-machine.js';
import { OrdersService } from '../orders/orders.service.js';
import type { AdminOrderFilter } from '../orders/orders.service.js';
import { StaffNotesService } from '../orders/staff-notes.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { FiscalReceiptsReader } from '../fiscalization/fiscal-receipts.reader.js';
import { HandReceiptsService } from '../fiscalization/hand-receipts.service.js';
import type { HandReceiptOutcome } from '../fiscalization/hand-receipts.service.js';
import { CodBlocksService } from './cod-blocks.service.js';
import { DiscountsService } from './discounts.service.js';
import { allowedActions, orderState, receiptRecordable } from './admin-order-actions.js';
import { PaymentProviderError } from '../payments/payment-provider.js';
import {
  isRecordable,
  isWaitingForTransfer,
  refusedRefund,
  RefundsService,
} from '../payments/refunds.service.js';
import type { Attention } from '../platform/attention.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { ShipmentsService } from '../shipping/shipments.service.js';
import { ukrainianPhone } from '../platform/phone.js';
import { StaffNamesReader } from '../users/staff-names.reader.js';

/** The largest order number Postgres `integer` holds: a longer digit string is not a number. */
const MAX_ORDER_NUMBER = 2_147_483_647;

/**
 * What each waybill filter looks for: the orders' statuses and their latest waybill's. The shipping
 * module knows which ones need attention (`needingStaff`).
 */
const WAYBILLS: Record<
  Exclude<WaybillFilter, 'attention'>,
  {
    readonly orders: readonly OrderStatus[];
    readonly shipments: readonly (ShipmentStatus | 'none')[];
  }
> = {
  none: { orders: ['fulfilling'], shipments: ['none', 'cancelled'] },
  ready: { orders: ['fulfilling'], shipments: ['queued', 'creating', 'created'] },
  moving: { orders: ['shipped'], shipments: ['in_transit', 'arrived', 'returning'] },
};

type Refusal =
  | 'order_not_fulfillable'
  | 'order_not_cancellable'
  | 'shipment_exists'
  | 'return_period_ended'
  | 'order_not_returnable'
  | 'order_not_completed'
  | 'parcel_not_closable'
  | 'refund_not_refused'
  | 'refund_not_recordable'
  | 'refund_recorded_differently'
  | 'receipt_not_recordable'
  | 'receipt_recorded_differently'
  | 'fiscal_code_taken';

const REFUSALS: Record<Refusal, string> = {
  order_not_fulfillable: 'Fulfilment starts from a paid card order or a confirmed COD order.',
  order_not_cancellable: 'This order can no longer be cancelled.',
  shipment_exists: 'This order has a waybill. Delete the waybill first, then cancel the order.',
  return_period_ended: 'The 14-day return period has ended for this order.',
  order_not_returnable: 'Only a delivered order can be returned.',
  order_not_completed: 'Only a completed order can be returned late.',
  parcel_not_closable:
    'Only a parcel that is lost or no longer tracked can be closed; the shop follows this one.',
  refund_not_refused: 'This order has no refused card refund to replace by a bank transfer.',
  refund_not_recordable: 'This order has no such refund waiting to be recorded.',
  refund_recorded_differently:
    'This transfer was already recorded with another reference, or by somebody else. The money may have been sent twice.',
  receipt_not_recordable:
    'The shop still tries to issue this receipt, or has issued it. Only a failed one can be recorded, and a sale receipt only once the order is paid.',
  receipt_recorded_differently:
    'This receipt was already recorded with another fiscal code. The customer may have two receipts.',
  fiscal_code_taken: 'Another receipt already has this fiscal code.',
};

/** Why a receipt issued by hand is not recorded. */
const RECEIPT_REFUSALS: Record<
  Exclude<HandReceiptOutcome, 'recorded' | 'already_recorded' | 'not_found'>,
  Refusal
> = {
  not_recordable: 'receipt_not_recordable',
  recorded_differently: 'receipt_recorded_differently',
  code_taken: 'fiscal_code_taken',
};

/**
 * Staff's orders (#247). In checkout, like the customer's own actions (#174), because a cancel
 * needs orders, payments and inventory in one transaction, and orders may not depend on
 * payments. Every action is audit-logged; every refusal is logged with actor, order and reason
 * (docs/api-conventions.md).
 */
@Injectable()
export class AdminOrdersService {
  private readonly logger = new Logger(AdminOrdersService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ShipmentsService) private readonly shipments: ShipmentsService,
    @Inject(RefundsService) private readonly refunds: RefundsService,
    @Inject(FiscalReceiptsReader) private readonly receipts: FiscalReceiptsReader,
    @Inject(HandReceiptsService) private readonly handReceipts: HandReceiptsService,
    @Inject(DiscountsService) private readonly discounts: DiscountsService,
    @Inject(CodBlocksService) private readonly codBlocks: CodBlocksService,
    @Inject(StaffNamesReader) private readonly staffNames: StaffNamesReader,
    @Inject(StaffNotesService) private readonly staffNotes: StaffNotesService,
  ) {}

  async list(query: AdminOrderListQuery): Promise<AdminOrderList> {
    const page = await this.orders.adminList({
      ...(query.status !== undefined && { statuses: query.status }),
      ...(query.paymentMethod !== undefined && { paymentMethod: query.paymentMethod }),
      ...(query.placedFrom !== undefined && { placedFrom: new Date(query.placedFrom) }),
      ...(query.placedTo !== undefined && { placedTo: new Date(query.placedTo) }),
      ...(query.q === undefined ? {} : search(query.q)),
      ...(await this.idsFor(query)),
      ...(query.userId !== undefined && { userId: query.userId }),
      limit: query.limit,
      ...(query.cursor !== undefined && { cursor: query.cursor }),
    });
    const waybills = await this.shipments.latestForOrders(page.items.map((order) => order.id));
    return {
      items: page.items.map((order) => ({ ...order, shipment: waybills.get(order.id) ?? null })),
      nextCursor: page.nextCursor,
    };
  }

  /** Orders picked by what other modules know: by waybill (#438), by money trouble (#493). */
  private async idsFor({ waybill, problem }: AdminOrderListQuery) {
    const picked = await Promise.all([
      ...(waybill === undefined ? [] : [this.idsByWaybill(waybill)]),
      ...(problem === undefined ? [] : [this.idsByProblem(problem)]),
    ]);
    const [first, ...others] = picked;
    if (first === undefined) return {};
    return { ids: first.filter((id) => others.every((ids) => ids.includes(id))) };
  }

  /** The orders a problem filter means (#493): those of the attention list, and excess money. */
  async idsByProblem(problem: OrderProblemFilter): Promise<string[]> {
    if (problem === 'excess_payment') return this.refunds.orderIdsWithExcess();
    const source = problem === 'receipt_failed' ? this.receipts : this.refunds;
    const items = await source.needingStaff();
    return orderIds(items.filter((item) => item.kind === problem));
  }

  /** How many orders each problem filter finds, reading every list once (#571). */
  async problemCounts(): Promise<Record<OrderProblemFilter, number>> {
    const [refunds, receipts, excess] = await Promise.all([
      this.refunds.needingStaff(),
      this.receipts.needingStaff(),
      this.refunds.orderIdsWithExcess(),
    ]);
    const count = (kind: Exclude<OrderProblemFilter, 'excess_payment'>) =>
      orderIds([...refunds, ...receipts].filter((item) => item.kind === kind)).length;
    return {
      refunded_outside: count('refunded_outside'),
      transfer_due: count('transfer_due'),
      refund_refused: count('refund_refused'),
      refund_unconfirmed: count('refund_unconfirmed'),
      excess_payment: excess.length,
      receipt_failed: count('receipt_failed'),
    };
  }

  /**
   * The orders a waybill filter means (#438). Only orders being packed or on their way are looked
   * at: few at a time, so the shipping module is asked about each of them.
   */
  async idsByWaybill(filter: WaybillFilter): Promise<string[]> {
    if (filter === 'attention') return orderIds(await this.shipments.needingStaff());
    const { orders, shipments } = WAYBILLS[filter];
    const ids = await this.orders.allIdsInStatuses(orders);
    const latest = await this.shipments.latestForOrders(ids);
    const found = ids.filter((id) => shipments.includes(latest.get(id)?.status ?? 'none'));
    if (filter === 'none') return found;
    // Asked for long ago and still not made: nothing to hand over (#477 V24). Or on its way, but no
    // longer tracked: a person has to find out where it is (#571).
    const waiting = new Set(orderIds(await this.shipments.needingStaff()));
    return found.filter((id) => !waiting.has(id));
  }

  async get(orderId: string): Promise<AdminOrder> {
    const order = await this.orders.adminView(orderId);
    if (order === undefined) throw notFound();
    const [payments, refunds, receipts, shipment, options, discountCode, blocks, notes] =
      await Promise.all([
        this.payments.paymentsForOrder(orderId),
        this.refunds.refundsForOrder(orderId),
        this.receipts.receiptsForOrder(orderId),
        this.shipments.shipmentForOrder(orderId),
        this.shipments.staffOptions(orderId),
        this.discounts.codeForOrder(orderId),
        this.codBlocks.activeBlocks(order.customer),
        this.staffNotes.forOrder(orderId),
      ]);
    // Customers are named on the order itself; only staff need looking up.
    const staffIdOf = (step: (typeof order.timeline)[number]) =>
      step.actorType === 'staff' ? step.actorId : null;
    const names = await this.staffNames.namesOf(
      [
        ...order.timeline.map(staffIdOf),
        ...refunds.map((refund) => refund.recordedBy),
        ...receipts.map((receipt) => receipt.recordedBy),
        ...blocks.map((block) => block.createdBy),
        ...notes.map((note) => note.authorId),
      ].filter((id) => id !== null),
    );
    const nameOf = (id: string | null) => (id === null ? null : (names.get(id) ?? null));
    return {
      ...order,
      timeline: order.timeline.map((step) => ({ ...step, actorName: nameOf(staffIdOf(step)) })),
      payments,
      refunds: refunds.map((refund) => ({
        ...refund,
        recordable: isRecordable(refund),
        recordedByName: nameOf(refund.recordedBy),
      })),
      receipts: receipts.map((receipt) => ({
        ...receipt,
        recordable: receiptRecordable(receipt, payments),
        recordedByName: nameOf(receipt.recordedBy),
      })),
      shipment,
      allowedActions: allowedActions({
        order: orderState(order),
        payments,
        refunds,
        receipts,
        shipment: options,
      }),
      staffNotes: notes.map((note) => ({ ...note, authorName: nameOf(note.authorId) })),
      discountCode,
      codBlocked: blocks.length > 0,
      codBlocks: blocks.map((block) => ({
        id: block.id,
        target: block.phone === null ? 'account' : 'phone',
        reason: block.reason,
        createdAt: block.createdAt,
        createdByName: nameOf(block.createdBy),
      })),
    };
  }

  /** `paid` or `confirmed` → `fulfilling`. Repeating it on a `fulfilling` order is a no-op. */
  async startFulfilment(orderId: string, actor: User, requestId: string): Promise<AdminOrder> {
    await this.db.transaction(async (tx) => {
      const result = await this.orders.applyEvent(
        orderId,
        { type: 'fulfilment_started', actor: 'staff' },
        actor.id,
        tx,
      );
      if (result.ok) {
        await this.audit.record(
          {
            action: 'order.fulfilment_started',
            entityType: 'order',
            entityId: orderId,
            changes: { status: { from: result.from, to: result.to } },
          },
          { actorId: actor.id, requestId },
          tx,
        );
        return;
      }
      if (result.error.kind === 'not_found') throw notFound();
      if (result.error.status === 'fulfilling') return;
      throw this.refused('order_not_fulfillable', 'start_fulfilment', actor.id, orderId);
    });
    return this.get(orderId);
  }

  /**
   * Cancels an order that has not left the shop: stock released, open card attempts retired. A paid
   * order goes to `refund_pending`, and the `payments.request_refund` job returns the money (#255).
   * A repeat is a no-op.
   */
  async cancel(
    orderId: string,
    reason: string,
    actor: User,
    requestId: string,
  ): Promise<AdminOrder> {
    const current = await this.orders.adminView(orderId);
    if (current === undefined) throw notFound();
    if (current.status === 'cancelled') return this.get(orderId);
    if (current.status === 'refund_pending') return this.get(orderId);
    if (!staffMay(orderState(current), 'cancel_requested')) {
      throw this.refused('order_not_cancellable', 'cancel', actor.id, orderId);
    }

    await this.db.transaction(async (tx) => {
      await this.payments.lockOrderPayments(orderId, tx);
      // An attempt in `processing` refuses with 409 `payment_in_progress` (ADR 0019).
      await this.payments.retireOpenAttempts(orderId, 'order_cancelled', tx);
      const result = await this.orders.applyEvent(
        orderId,
        { type: 'cancel_requested', actor: 'staff' },
        actor.id,
        tx,
        { note: reason },
      );
      if (!result.ok) {
        if (result.error.kind === 'not_found') throw notFound();
        // Cancelled meanwhile (the expiry job, the customer, another staff member): the same
        // outcome.
        if (result.error.status === 'cancelled' || result.error.status === 'refund_pending') {
          return;
        }
        throw this.refused('order_not_cancellable', 'cancel', actor.id, orderId);
      }
      // #251: the parcel would still be with Nova Poshta. Asked under the order's lock, which a new
      // shipment takes too, so the two never both succeed (#470 S2).
      if (await this.shipments.hasLiveShipment(orderId, tx)) {
        throw this.refused('shipment_exists', 'cancel', actor.id, orderId);
      }
      // A paid order goes to `refund_pending` (ADR 0011); its `order.refund_pending` starts the
      // refund (#255). Either way the goods never left: their reservation is released.
      await this.inventory.release(orderId, tx);
      await this.audit.record(
        {
          action: 'order.cancelled',
          entityType: 'order',
          entityId: orderId,
          changes: {
            status: { from: result.from, to: result.to },
            reason: { from: null, to: reason },
          },
        },
        { actorId: actor.id, requestId },
        tx,
      );
    });
    this.logger.log({ orderId, actorId: actor.id }, 'Order cancelled by staff');
    return this.get(orderId);
  }

  /**
   * The customer sent a delivered order back within the return period (#257): `delivered` →
   * `refund_pending`, and `order.refund_pending` starts the refund (a bank transfer for COD).
   * Returned goods are restocked by staff after inspection (decision 2). A repeat on an order
   * already returned is a no-op.
   */
  async returnOrder(
    orderId: string,
    reason: string,
    actor: User,
    requestId: string,
  ): Promise<AdminOrder> {
    await this.db.transaction(async (tx) => {
      const result = await this.orders.applyEvent(
        orderId,
        { type: 'return_received', actor: 'staff' },
        actor.id,
        tx,
        { note: reason },
      );
      if (!result.ok) {
        if (result.error.kind === 'not_found') throw notFound();
        const status = result.error.status;
        // Already returned (another tab, another staff member): the same outcome.
        if (status === 'refund_pending' || status === 'refunded') {
          if (await this.orders.hadEvent(orderId, { type: 'return_received' }, tx)) return;
        }
        if (status === 'completed') {
          throw this.refused('return_period_ended', 'return', actor.id, orderId);
        }
        throw this.refused('order_not_returnable', 'return', actor.id, orderId);
      }
      await this.audit.record(
        {
          action: 'order.return_received',
          entityType: 'order',
          entityId: orderId,
          changes: {
            status: { from: result.from, to: result.to },
            reason: { from: null, to: reason },
          },
        },
        { actorId: actor.id, requestId },
        tx,
      );
    });
    this.logger.log({ orderId, actorId: actor.id }, 'Return received by staff');
    return this.get(orderId);
  }

  /**
   * Staff close a sent parcel tracking cannot finish: lost, or no longer tracked (#433 R2, ADR
   * 0011 `parcel_returned`). A card order goes to `refund_pending`, whose event starts the refund;
   * a COD order ends as `returned`. The goods left the stock when the parcel did: staff add them
   * again if they came back. A repeat, or tracking having been faster, is a no-op.
   */
  async closeParcel(
    orderId: string,
    reason: string,
    actor: User,
    requestId: string,
  ): Promise<AdminOrder> {
    if ((await this.orders.adminView(orderId)) === undefined) throw notFound();
    await this.db.transaction(async (tx) => {
      // The parcel first, then its order: the order tracking locks them in.
      const parcel = await this.shipments.lockParcelToClose(orderId, tx);
      const result =
        parcel === undefined
          ? undefined
          : await this.orders.applyEvent(
              orderId,
              { type: 'parcel_returned', actor: 'staff' },
              actor.id,
              tx,
              { note: reason },
            );
      if (parcel === undefined || result?.ok !== true) {
        if (await this.orders.hadEvent(orderId, { type: 'parcel_returned' }, tx)) return;
        throw this.refused('parcel_not_closable', 'close_parcel', actor.id, orderId);
      }
      const shipment = await this.shipments.closeParcel(parcel, tx);
      await this.audit.record(
        {
          action: 'order.parcel_closed',
          entityType: 'order',
          entityId: orderId,
          changes: {
            status: { from: result.from, to: result.to },
            shipment,
            reason: { from: null, to: reason },
          },
        },
        { actorId: actor.id, requestId },
        tx,
      );
      this.logger.log({ orderId, actorId: actor.id, shipment }, 'Parcel closed by staff');
    });
    return this.get(orderId);
  }

  /**
   * The shop agreed to take back an order after its return period (#472 T9): the money goes back in
   * full with a return receipt, and the order stays `completed` (ADR 0011). A repeat is a no-op.
   */
  async returnLate(
    orderId: string,
    reason: string,
    actor: User,
    requestId: string,
  ): Promise<AdminOrder> {
    const current = await this.orders.adminView(orderId);
    if (current === undefined) throw notFound();
    // Final, so it needs no lock.
    if (current.status !== 'completed') {
      throw this.refused('order_not_completed', 'late_return', actor.id, orderId);
    }
    const refundId = await this.db.transaction(async (tx) => {
      const requested = await this.refunds.requestLateReturn(orderId, tx);
      if (requested === undefined) return undefined;
      await this.audit.record(
        {
          action: 'order.late_return_recorded',
          entityType: 'order',
          entityId: orderId,
          changes: { reason: { from: null, to: reason }, refundId: { from: null, to: requested } },
        },
        { actorId: actor.id, requestId },
        tx,
      );
      return requested;
    });
    if (refundId !== undefined) {
      this.logger.log({ orderId, actorId: actor.id, refundId }, 'Late return recorded by staff');
    }
    return this.get(orderId);
  }

  /**
   * The provider refused a card refund, so staff will send the money by bank transfer (#472 T1).
   * Before they pay: from here on the shop no longer retries the card. They record the transfer
   * with `recordRefund`. A repeat is a no-op.
   */
  async refundByTransfer(orderId: string, actor: User, requestId: string): Promise<AdminOrder> {
    if ((await this.orders.adminView(orderId)) === undefined) throw notFound();
    const refunds = await this.refunds.refundsForOrder(orderId);
    if (refunds.some((refund) => isWaitingForTransfer(refund))) return this.get(orderId);
    const refused = refusedRefund(refunds);
    if (refused === undefined) {
      throw this.refused('refund_not_refused', 'refund_by_transfer', actor.id, orderId);
    }
    if (await this.wentBack(refused.id)) return this.get(orderId);
    await this.db.transaction(async (tx) => {
      const transferId = await this.refunds.switchToTransfer(refused.id, tx);
      if (transferId === undefined) {
        throw this.refused('refund_not_refused', 'refund_by_transfer', actor.id, orderId);
      }
      await this.audit.record(
        {
          action: 'refund.switched_to_transfer',
          entityType: 'refund',
          entityId: transferId,
          changes: { method: { from: 'provider', to: 'bank_transfer' } },
        },
        { actorId: actor.id, requestId },
        tx,
      );
    });
    this.logger.log({ orderId, actorId: actor.id }, 'Refused refund switched to a bank transfer');
    return this.get(orderId);
  }

  /** Whether a refused refund's money is back after all; 503 while the provider cannot say. */
  private async wentBack(refundId: string): Promise<boolean> {
    try {
      return await this.refunds.settleIfReversed(refundId);
    } catch (error) {
      if (!(error instanceof PaymentProviderError)) throw error;
      throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'provider_unavailable',
        detail:
          'The payment provider gave no clear answer, or a card refund is still running, so the money may already be on its way back. Do not send a transfer; try again later.',
      });
    }
  }

  /**
   * Staff sent an order's refund by bank transfer (#257, #472): the refund is recorded and the order
   * becomes `refunded`. A repeat is a no-op; another reference for it is refused (#472 T11).
   */
  async recordRefund(
    orderId: string,
    request: RecordRefundRequest,
    actor: User,
    requestId: string,
  ): Promise<AdminOrder> {
    const current = await this.orders.adminView(orderId);
    if (current === undefined) throw notFound();
    const { refundId, reference = null } = request;
    const before = (await this.refunds.refundsForOrder(orderId)).find((row) => row.id === refundId);
    await this.db.transaction(async (tx) => {
      const recorded = await this.refunds.recordBankTransfer(
        orderId,
        { refundId, actorId: actor.id, reference },
        tx,
      );
      if (recorded.outcome === 'already_recorded') return;
      if (recorded.outcome === 'nothing_to_record') {
        throw this.refused('refund_not_recordable', 'record_refund', actor.id, orderId);
      }
      if (recorded.outcome === 'recorded_differently') {
        throw this.refused('refund_recorded_differently', 'record_refund', actor.id, orderId);
      }
      await this.audit.record(
        {
          action: 'refund.recorded',
          entityType: 'refund',
          entityId: refundId,
          changes: {
            status: { from: before?.status ?? null, to: 'succeeded' },
            reference: { from: null, to: reference },
          },
        },
        { actorId: actor.id, requestId },
        tx,
      );
    });
    this.logger.log({ orderId, actorId: actor.id }, 'Bank-transfer refund recorded by staff');
    return this.get(orderId);
  }

  /**
   * Staff issued by hand a receipt the shop could not (#433 R3): it is recorded with its fiscal code,
   * and no job sends or reports it again. A repeat is a no-op.
   */
  async recordReceipt(
    orderId: string,
    { receiptId, fiscalCode }: RecordReceiptRequest,
    actor: User,
    requestId: string,
  ): Promise<AdminOrder> {
    if ((await this.orders.adminView(orderId)) === undefined) throw notFound();
    await this.db.transaction(async (tx) => {
      const recorded = { receiptId, fiscalCode, actorId: actor.id };
      const outcome = await this.handReceipts.record(orderId, recorded, tx);
      if (outcome === 'already_recorded') return;
      if (outcome === 'not_found') throw notFound('No such receipt on this order.');
      if (outcome !== 'recorded') {
        throw this.refused(RECEIPT_REFUSALS[outcome], 'record_receipt', actor.id, orderId);
      }
      await this.audit.record(
        {
          action: 'fiscal_receipt.recorded_by_hand',
          entityType: 'fiscal_receipt',
          entityId: receiptId,
          changes: {
            status: { from: 'failed', to: 'issued' },
            fiscalCode: { from: null, to: fiscalCode },
          },
        },
        { actorId: actor.id, requestId },
        tx,
      );
      this.logger.log({ orderId, actorId: actor.id, receiptId }, 'Receipt issued by hand recorded');
    });
    return this.get(orderId);
  }

  /** Logs a refused staff action (who, which order, why), then returns its 409. */
  private refused(
    refusal: Refusal,
    action: string,
    actorId: string,
    orderId: string,
  ): ProblemException {
    this.logger.warn({ actorId, orderId, action, reason: refusal }, 'Staff action refused');
    return new ProblemException(HttpStatus.CONFLICT, { code: refusal, detail: REFUSALS[refusal] });
  }
}

/** Each order once: it may have several problems. */
const orderIds = (items: readonly Attention[]) => [...new Set(items.map((item) => item.orderId))];

/** `q`: a phone (any Ukrainian spelling), else an order number, else an email (#247, decision 3). */
function search(q: string): Pick<AdminOrderFilter, 'number' | 'phone' | 'email'> {
  const phone = ukrainianPhone(q);
  if (phone !== undefined) return { phone };
  const digits = q.replace(/^№/, '');
  if (/^\d{1,10}$/.test(digits) && Number(digits) <= MAX_ORDER_NUMBER) {
    return { number: Number(digits) };
  }
  if (q.includes('@')) return { email: q.toLowerCase() };
  // Nothing else is searchable: match no order rather than every order.
  return { number: 0 };
}

const notFound = (detail = 'No such order.') =>
  new ProblemException(HttpStatus.NOT_FOUND, { code: 'not_found', detail });
