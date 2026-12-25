import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { ChangeDeliveryRequest, FieldError, User } from '@shop/contracts';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { deliveryChangeable, OrdersService } from '../orders/orders.service.js';
import type { NewDelivery, OrderForShipment } from '../orders/orders.service.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { ShipmentsService } from '../shipping/shipments.service.js';
import { ShippingService } from '../shipping/shipping.service.js';
import { assertPointFits, assertValueFits, checkedName, checkedPhone } from './recipient-check.js';

type Changes = Record<string, { from: string | null; to: string | null }>;

const REFUSALS = {
  shipment_exists: 'This order has a waybill. Delete the waybill first, then change the delivery.',
  delivery_not_changeable:
    'The order was sent, cancelled or refunded: its delivery stays as it is.',
} as const;

/**
 * Staff correct who collects an order's parcel and where (#470 S5): a parcel that does not fit the
 * locker, a branch that closed, a mistyped phone. Only until a waybill exists.
 */
@Injectable()
export class OrderDeliveryService {
  private readonly logger = new Logger(OrderDeliveryService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(ShippingService) private readonly shipping: ShippingService,
    @Inject(ShipmentsService) private readonly shipments: ShipmentsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Changes what is given and differs; a repeat changes nothing. */
  async change(
    orderId: string,
    request: ChangeDeliveryRequest,
    actor: User,
    requestId: string,
  ): Promise<void> {
    const wanted = checked(request);
    const fields = await this.db.transaction(async (tx) => {
      // Asking for a waybill takes the same lock, so it never gets the old name or point (#470 S2).
      const order = await this.orders.orderForShipment(orderId, tx);
      if (order === undefined) {
        throw new ProblemException(HttpStatus.NOT_FOUND, {
          code: 'not_found',
          detail: 'No such order.',
        });
      }
      if (!deliveryChangeable(order.status)) {
        throw this.refused('delivery_not_changeable', actor.id, orderId);
      }
      if (await this.shipments.hasLiveShipment(orderId, tx)) {
        throw this.refused('shipment_exists', actor.id, orderId);
      }
      const changes = contactChanges(order, wanted);
      const delivery: NewDelivery = { ...contact(order), ...wanted };
      const { pickupPointId } = request;
      if (pickupPointId === undefined || pickupPointId === order.pickupPointId) {
        if (Object.keys(changes).length === 0) return [];
        await this.orders.changeDelivery(orderId, delivery, tx);
      } else {
        const point = await this.shipping.pointForOrder(pickupPointId, tx);
        assertPointFits(point, order.paymentMethod);
        assertValueFits(point, order.totalAmount);
        changes.pickupPointId = { from: order.pickupPointId, to: point.id };
        await this.orders.changeDelivery(orderId, { ...delivery, point }, tx);
      }
      await this.audit.record(
        { action: 'order.delivery_changed', entityType: 'order', entityId: orderId, changes },
        { actorId: actor.id, requestId },
        tx,
      );
      return Object.keys(changes);
    });
    if (fields.length > 0) {
      this.logger.log({ orderId, actorId: actor.id, fields }, 'Delivery changed by staff');
    }
  }

  private refused(code: keyof typeof REFUSALS, actorId: string, orderId: string): ProblemException {
    this.logger.warn(
      { actorId, orderId, action: 'change_delivery', reason: code },
      'Staff action refused',
    );
    return new ProblemException(HttpStatus.CONFLICT, { code, detail: REFUSALS[code] });
  }
}

type Contact = Omit<NewDelivery, 'point'>;

const contact = ({ lastName, firstName, paternalName, phone }: OrderForShipment): Contact => ({
  lastName,
  firstName,
  paternalName,
  phone,
});

/** The given contact fields as stored, or 400 naming every bad one. */
function checked(request: ChangeDeliveryRequest): Partial<Contact> {
  const errors: FieldError[] = [];
  const { lastName, firstName, paternalName, phone } = request;
  const wanted = {
    ...(lastName !== undefined && { lastName: checkedName(lastName, '/lastName', errors) }),
    ...(firstName !== undefined && { firstName: checkedName(firstName, '/firstName', errors) }),
    ...(paternalName !== undefined && {
      paternalName:
        paternalName === null ? null : checkedName(paternalName, '/paternalName', errors),
    }),
    ...(phone !== undefined && { phone: checkedPhone(phone, '/phone', errors) }),
  };
  if (errors.length > 0) throw new ValidationProblemException(errors);
  return wanted;
}

/** What differs, masked for the audit log (docs/api-conventions.md): enough to tell that it did. */
function contactChanges(order: OrderForShipment, wanted: Partial<Contact>): Changes {
  const changes: Changes = {};
  for (const field of ['lastName', 'firstName', 'paternalName', 'phone'] as const) {
    const to = wanted[field];
    if (to === undefined || to === order[field]) continue;
    const mask = field === 'phone' ? lastDigits : firstLetter;
    changes[field] = { from: mask(order[field]), to: mask(to) };
  }
  return changes;
}

const firstLetter = (name: string | null) => (name === null ? null : `${name.slice(0, 1)}***`);
const lastDigits = (phone: string | null) => (phone === null ? null : `***${phone.slice(-4)}`);
