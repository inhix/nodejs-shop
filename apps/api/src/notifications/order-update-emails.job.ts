import { Inject, Injectable } from '@nestjs/common';

import { ORDER_STATUS_EVENTS } from '../orders/orders.events.js';
import type { OrderEventPayload } from '../orders/orders.events.js';
import { paymentExcess } from '../payments/payments.events.js';
import type { PaymentEventPayload } from '../payments/payments.events.js';
import { PaymentsService } from '../payments/payments.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { ShipmentsService } from '../shipping/shipments.service.js';
import { OrderEmails } from './order-emails.service.js';
import {
  renderExcessPayment,
  renderOrderCancelled,
  renderOrderPaid,
  renderOrderRefunded,
  renderOrderShipped,
  renderOrderSwitchedToCod,
  renderParcelUndelivered,
  renderReturnReceived,
} from './templates/order-updates.js';

type Envelope = EventEnvelope<OrderEventPayload>;

/** Payment received (`order.paid`, ADR 0023, #265). */
@Injectable()
export class OrderPaidEmailJob implements JobHandler<Envelope> {
  readonly queue = 'notifications';
  readonly name = 'notifications.order_paid';
  readonly consumes = ORDER_STATUS_EVENTS.paid;
  readonly schema = envelopeSchema(ORDER_STATUS_EVENTS.paid);

  constructor(@Inject(OrderEmails) private readonly emails: OrderEmails) {}

  async handle(data: Envelope): Promise<void> {
    await this.emails.send(data.eventId, data.payload.orderId, 'order_paid', renderOrderPaid);
  }
}

/**
 * A card order the customer switched to cash on delivery (#476 U8): without it, the last email
 * still asks for a card payment by a deadline. Only a switch writes `order.confirmed`; an order
 * placed as cash on delivery has `order.placed`.
 */
@Injectable()
export class OrderSwitchedToCodEmailJob implements JobHandler<Envelope> {
  readonly queue = 'notifications';
  readonly name = 'notifications.order_switched_to_cod';
  readonly consumes = ORDER_STATUS_EVENTS.confirmed;
  readonly schema = envelopeSchema(ORDER_STATUS_EVENTS.confirmed);

  constructor(@Inject(OrderEmails) private readonly emails: OrderEmails) {}

  async handle(data: Envelope): Promise<void> {
    await this.emails.send(
      data.eventId,
      data.payload.orderId,
      'order_switched_to_cod',
      renderOrderSwitchedToCod,
    );
  }
}

/**
 * Parcel on its way (`order.shipped`): the waybill number and the pickup point. Not for one that is
 * already lost (#470 S8): staff tell the customer, as the alert asks them to.
 */
@Injectable()
export class OrderShippedEmailJob implements JobHandler<Envelope> {
  readonly queue = 'notifications';
  readonly name = 'notifications.order_shipped';
  readonly consumes = ORDER_STATUS_EVENTS.shipped;
  readonly schema = envelopeSchema(ORDER_STATUS_EVENTS.shipped);

  constructor(
    @Inject(OrderEmails) private readonly emails: OrderEmails,
    @Inject(ShipmentsService) private readonly shipments: ShipmentsService,
  ) {}

  async handle(data: Envelope): Promise<void> {
    const shipment = await this.shipments.shipmentForOrder(data.payload.orderId);
    if (shipment?.status === 'lost') return;
    await this.emails.send(data.eventId, data.payload.orderId, 'order_shipped', (context) =>
      renderOrderShipped(context, shipment?.waybillNumber ?? null),
    );
  }
}

/** An unpaid order cancelled (`order.cancelled`): nothing to refund. */
@Injectable()
export class OrderCancelledEmailJob implements JobHandler<Envelope> {
  readonly queue = 'notifications';
  readonly name = 'notifications.order_cancelled';
  readonly consumes = ORDER_STATUS_EVENTS.cancelled;
  readonly schema = envelopeSchema(ORDER_STATUS_EVENTS.cancelled);

  constructor(@Inject(OrderEmails) private readonly emails: OrderEmails) {}

  async handle(data: Envelope): Promise<void> {
    await this.emails.send(
      data.eventId,
      data.payload.orderId,
      'order_cancelled',
      renderOrderCancelled,
    );
  }
}

/**
 * Money will go back (`order.refund_pending`, ADR 0011): a paid order cancelled says so
 * (#265, decision 3); a delivered or refused parcel back with the shop is a received return; one
 * that staff closed did not reach the customer (#433 R2).
 */
@Injectable()
export class OrderRefundPendingEmailJob implements JobHandler<Envelope> {
  readonly queue = 'notifications';
  readonly name = 'notifications.order_refund_pending';
  readonly consumes = ORDER_STATUS_EVENTS.refund_pending;
  readonly schema = envelopeSchema(ORDER_STATUS_EVENTS.refund_pending);

  constructor(@Inject(OrderEmails) private readonly emails: OrderEmails) {}

  async handle(data: Envelope): Promise<void> {
    const { orderId, previousStatus } = data.payload;
    if (previousStatus === 'paid' || previousStatus === 'fulfilling') {
      await this.emails.send(data.eventId, orderId, 'order_cancelled', renderOrderCancelled);
      return;
    }
    const undelivered = await this.emails.parcelClosedByStaff(orderId);
    await this.emails.send(
      data.eventId,
      orderId,
      'return_received',
      undelivered ? renderParcelUndelivered : renderReturnReceived,
    );
  }
}

/** Money returned (`order.refunded`): the amount, to the card or by bank transfer. */
@Injectable()
export class OrderRefundedEmailJob implements JobHandler<Envelope> {
  readonly queue = 'notifications';
  readonly name = 'notifications.order_refunded';
  readonly consumes = ORDER_STATUS_EVENTS.refunded;
  readonly schema = envelopeSchema(ORDER_STATUS_EVENTS.refunded);

  constructor(
    @Inject(OrderEmails) private readonly emails: OrderEmails,
    @Inject(RefundsService) private readonly refunds: RefundsService,
  ) {}

  async handle(data: Envelope): Promise<void> {
    const refund = await this.refunds.refundOfOrderPayment(data.payload.orderId);
    if (refund === null) throw new Error(`Order ${data.payload.orderId} has no refund`);
    await this.emails.send(data.eventId, data.payload.orderId, 'order_refunded', (context) =>
      renderOrderRefunded(context, refund),
    );
  }
}

/** A payment the order could not use goes back at once (`payment.excess`, #433 R9): why, and how much. */
@Injectable()
export class ExcessPaymentEmailJob implements JobHandler<EventEnvelope<PaymentEventPayload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.payment_excess';
  readonly consumes = paymentExcess;
  readonly schema = envelopeSchema(paymentExcess);

  constructor(
    @Inject(OrderEmails) private readonly emails: OrderEmails,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  async handle(data: EventEnvelope<PaymentEventPayload>): Promise<void> {
    const { paymentId, orderId, excessReason } = data.payload;
    const payment = await this.payments.paymentForReceipt(paymentId);
    if (payment === undefined) throw new Error(`No payment ${paymentId}`);
    await this.emails.send(data.eventId, orderId, 'payment_excess', (context) =>
      renderExcessPayment(context, { amount: payment.amount, reason: excessReason }),
    );
  }
}
