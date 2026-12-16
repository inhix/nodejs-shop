import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  AdminOrder,
  AdminOrderList,
  AdminOrderListQuery,
  OrderStatus,
  User,
} from '@shop/contracts';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OrdersService } from '../orders/orders.service.js';
import type { AdminOrderFilter } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { ShipmentsService } from '../shipping/shipments.service.js';
import { ukrainianPhone } from './phone.js';

/** Statuses staff may cancel now (#247, decision 1). Paid and card `fulfilling` need refunds (4h). */
const CANCELLABLE = new Set<OrderStatus>(['pending_payment', 'confirmed', 'fulfilling']);

/** The largest order number Postgres `integer` holds: a longer digit string is not a number. */
const MAX_ORDER_NUMBER = 2_147_483_647;

type Refusal =
  'order_not_fulfillable' | 'order_not_cancellable' | 'refund_not_available' | 'shipment_exists';

const REFUSALS: Record<Refusal, string> = {
  order_not_fulfillable: 'Fulfilment starts from a paid card order or a confirmed COD order.',
  order_not_cancellable: 'This order can no longer be cancelled.',
  refund_not_available:
    'A paid order is cancelled into a refund, which is not available yet. Contact the customer.',
  shipment_exists: 'This order has a waybill. Delete the waybill first, then cancel the order.',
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
  ) {}

  list(query: AdminOrderListQuery): Promise<AdminOrderList> {
    return this.orders.adminList({
      ...(query.status !== undefined && { statuses: query.status }),
      ...(query.paymentMethod !== undefined && { paymentMethod: query.paymentMethod }),
      ...(query.placedFrom !== undefined && { placedFrom: new Date(query.placedFrom) }),
      ...(query.placedTo !== undefined && { placedTo: new Date(query.placedTo) }),
      ...(query.q === undefined ? {} : search(query.q)),
      limit: query.limit,
      ...(query.cursor !== undefined && { cursor: query.cursor }),
    });
  }

  async get(orderId: string): Promise<AdminOrder> {
    const order = await this.orders.adminView(orderId);
    if (order === undefined) throw notFound();
    const [payments, shipment] = await Promise.all([
      this.payments.paymentsForOrder(orderId),
      this.shipments.shipmentForOrder(orderId),
    ]);
    return { ...order, payments, shipment };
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
   * Cancels an unpaid order (or a COD one being packed): stock released, open card attempts
   * retired. A repeat on a cancelled order is a no-op. A paid order needs a refund (4h).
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
    this.checkCancellable(current.status, current.paymentMethod, actor.id, orderId);
    // #251: the parcel would still be with Nova Poshta.
    if (await this.shipments.hasLiveShipment(orderId)) {
      throw this.refused('shipment_exists', 'cancel', actor.id, orderId);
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
        // Cancelled meanwhile (the expiry job, the customer): the same outcome.
        if (result.error.status === 'cancelled') return;
        throw this.refused('order_not_cancellable', 'cancel', actor.id, orderId);
      }
      // A payment that landed while we waited makes the machine cancel into a refund
      // (ADR 0011): refuse, and roll everything back.
      if (result.to !== 'cancelled') {
        throw this.refused('refund_not_available', 'cancel', actor.id, orderId);
      }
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

  private checkCancellable(
    status: OrderStatus,
    paymentMethod: AdminOrder['paymentMethod'],
    actorId: string,
    orderId: string,
  ): void {
    if (status === 'paid' || (status === 'fulfilling' && paymentMethod === 'card')) {
      throw this.refused('refund_not_available', 'cancel', actorId, orderId);
    }
    if (!CANCELLABLE.has(status)) {
      throw this.refused('order_not_cancellable', 'cancel', actorId, orderId);
    }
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

const notFound = () =>
  new ProblemException(HttpStatus.NOT_FOUND, { code: 'not_found', detail: 'No such order.' });
