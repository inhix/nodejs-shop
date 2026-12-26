import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale, Order } from '@shop/contracts';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OrdersService } from '../orders/orders.service.js';
import type { OrderCaller, PayableOrder } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { CodBlocksService, codUnavailable } from './cod-blocks.service.js';
import { MAX_OPEN_COD_ORDERS_PER_PHONE, samplesByCardOnly } from './checkout.service.js';
import { lockersByCardOnly } from './recipient-check.js';

/** Statuses a customer may cancel from (ADR 0011); later ones go through staff and refunds. */
const CANCELLABLE = new Set(['pending_payment', 'confirmed']);

/**
 * What a customer may still do to an order before it ships (#174, ADR 0011): cancel it, or pay
 * on delivery instead of by card. In checkout because each needs orders, inventory and payments
 * in one transaction, and the COD limit lives here.
 *
 * Both run under the per-order payment lock, so they take turns with a payment attempt being
 * started and with the expiry job. An attempt in `processing` refuses them (409); unpaid ones
 * are retired and their invoices removed after commit. The order machine decides under the
 * order's row lock; repeating an action that already happened answers the order as it is
 * (#174, decision 5).
 */
@Injectable()
export class OrderActionsService {
  private readonly logger = new Logger(OrderActionsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(CodBlocksService) private readonly codBlocks: CodBlocksService,
  ) {}

  /** `pending_payment` and `confirmed` orders: cancelled, stock released, attempts retired. */
  async cancel(orderId: string, caller: OrderCaller, locale: Locale): Promise<Order> {
    const order = await this.find(orderId, caller);
    if (order.status !== 'cancelled') {
      if (!CANCELLABLE.has(order.status)) throw notCancellable();
      await this.db.transaction(async (tx) => {
        await this.payments.lockOrderPayments(order.id, tx);
        // Their invoices are removed by a queued job after commit, not here (#228, V1).
        await this.payments.retireOpenAttempts(order.id, 'order_cancelled', tx);
        const result = await this.orders.applyEvent(
          order.id,
          { type: 'cancel_requested', actor: 'customer' },
          caller.userId ?? null,
          tx,
        );
        if (result.ok) {
          // The machine also cancels a paid order (into a refund, ADR 0011): if a payment
          // landed while we waited for the order's row, refuse, and roll everything back.
          if (!CANCELLABLE.has(result.from)) throw notCancellable();
          await this.inventory.release(order.id, tx);
        } else if (!('status' in result.error) || result.error.status !== 'cancelled') {
          // Cancelled meanwhile (the expiry job, another tab) is a repeat; anything else moved
          // on (paid, say) and is no longer the customer's to cancel here.
          throw notCancellable();
        }
      });
      this.logger.log({ orderId: order.id }, 'Order cancelled by the customer');
    }
    return this.orders.getForCaller(order.id, caller, locale);
  }

  /** A `pending_payment` card order becomes a confirmed COD order, within the COD limit. */
  async switchToCod(orderId: string, caller: OrderCaller, locale: Locale): Promise<Order> {
    const order = await this.find(orderId, caller);
    if (order.paymentMethod !== 'cod') {
      if (order.status !== 'pending_payment') throw notSwitchable();
      // An order's lines never change, so this needs no lock.
      if (await this.orders.hasOnlySamples(order.id)) {
        throw new ProblemException(HttpStatus.CONFLICT, samplesByCardOnly);
      }
      await this.db.transaction(async (tx) => {
        await this.payments.lockOrderPayments(order.id, tx);
        // Their invoices are removed by a queued job after commit, not here (#228, V1).
        await this.payments.retireOpenAttempts(order.id, 'switched_to_cod', tx);
        // Staff may change the phone until we hold the order's row: check the one it has now (#581).
        const current = await this.orders.orderForShipment(order.id, tx);
        const phone = current?.phone ?? order.customerPhone;
        // #299: the same block as checkout; card payment still works.
        if (
          await this.codBlocks.isBlocked(
            { phone, userId: caller.userId, email: order.customerEmail },
            tx,
          )
        ) {
          throw codUnavailable();
        }
        await this.checkCodLimit(phone, tx);
        const result = await this.orders.applyEvent(
          order.id,
          { type: 'switched_to_cod', actor: 'customer' },
          caller.userId ?? null,
          tx,
        );
        // Paid or expired meanwhile: the order machine refused under the order's row lock.
        if (!result.ok) throw notSwitchable();
        // Under that lock too: staff may have just moved the parcel to a locker (#470 S5).
        if (await this.orders.goesToLocker(order.id, tx)) {
          throw new ProblemException(HttpStatus.CONFLICT, lockersByCardOnly);
        }
        await this.payments.createCodPayment(order.id, order.totalAmount, tx);
      });
      this.logger.log({ orderId: order.id }, 'Order switched to cash on delivery');
    }
    return this.orders.getForCaller(order.id, caller, locale);
  }

  private async find(orderId: string, caller: OrderCaller): Promise<PayableOrder> {
    const order = await this.orders.orderForPayment(orderId, caller);
    if (order === undefined) {
      throw new ProblemException(HttpStatus.NOT_FOUND, {
        code: 'not_found',
        detail: 'No such order.',
      });
    }
    return order;
  }

  /** The same limit as checkout (#167), under the same per-phone lock. */
  private async checkCodLimit(phone: string, tx: Transaction): Promise<void> {
    const open = await this.orders.lockAndCountOpenCodOrders(phone, tx);
    if (open >= MAX_OPEN_COD_ORDERS_PER_PHONE) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'cod_limit',
        detail: `At most ${String(MAX_OPEN_COD_ORDERS_PER_PHONE)} cash-on-delivery orders can be on their way to one phone. Pay by card, or wait for one to arrive.`,
      });
    }
  }
}

function notCancellable(): ProblemException {
  return new ProblemException(HttpStatus.CONFLICT, {
    code: 'order_not_cancellable',
    detail: 'This order can no longer be cancelled here. Contact us if you need help.',
  });
}

function notSwitchable(): ProblemException {
  return new ProblemException(HttpStatus.CONFLICT, {
    code: 'order_not_switchable',
    detail: 'Only an order still waiting for its card payment can switch to cash on delivery.',
  });
}
