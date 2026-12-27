import { Inject, Injectable } from '@nestjs/common';

import { OrdersService } from '../orders/orders.service.js';
import { EmailService } from './email.service.js';
import type { SendOutcome } from './email.service.js';
import { renderStaffAlert } from './templates/staff-alert.js';
import type { StaffAlert } from './templates/staff-alert.js';

/**
 * Alerts to `STAFF_ALERT_EMAIL` about what needs a person (#265): once per event, in
 * Ukrainian, with the order number and record IDs only (a colleague's address in the one about
 * their second factor). No address configured: nothing is sent.
 */
@Injectable()
export class StaffAlerts {
  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(OrdersService) private readonly orders: OrdersService,
  ) {}

  async send(
    eventId: string,
    orderId: string | null,
    alert: Omit<StaffAlert, 'orderNumber'>,
  ): Promise<SendOutcome> {
    const { staffAlertEmail: to, shopName } = this.emails;
    if (to === undefined || shopName === undefined) return 'not_configured';
    const order = orderId === null ? undefined : await this.orders.orderForEmail(orderId);
    return this.emails.sendOnce({
      dedupKey: `${eventId}.staff_alert`,
      template: 'staff_alert',
      locale: 'uk',
      to,
      render: () =>
        renderStaffAlert({ ...alert, orderNumber: order?.order.number ?? null }, shopName),
    });
  }
}
