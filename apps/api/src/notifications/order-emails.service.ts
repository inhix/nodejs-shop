import { Inject, Injectable } from '@nestjs/common';
import type { Locale, Order } from '@shop/contracts';

import { OrdersService } from '../orders/orders.service.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { EmailService } from './email.service.js';
import type { SendOutcome } from './email.service.js';
import type { RenderedEmail } from './templates/format.js';

/** Injection token: opens the sealed guest order tokens (the API's `ORDER_TOKEN_KEY`). */
export const GUEST_TOKEN_OPENER = Symbol('GUEST_TOKEN_OPENER');

/** What every customer order email knows (ADR 0023). */
export interface OrderEmailContext {
  readonly order: Order;
  readonly locale: Locale;
  readonly firstName: string;
  /** The order page; a guest's carries the token in the fragment while it is kept. */
  readonly orderUrl: string;
  /** A guest whose token is gone: the link opens only in the browser they ordered from. */
  readonly guestWithoutToken: boolean;
}

/**
 * Sends one email about an order to its customer, once per event (ADR 0023, #263, #265). A guest's
 * link carries their token in the URL fragment, which browsers never send to a server (#236 C3);
 * the token is opened from the sealed copy kept a day after checkout and never logged.
 */
@Injectable()
export class OrderEmails {
  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(GUEST_TOKEN_OPENER) private readonly sealer: TokenSealer,
  ) {}

  async send(
    eventId: string,
    orderId: string,
    template: string,
    render: (context: OrderEmailContext) => RenderedEmail,
  ): Promise<SendOutcome> {
    const storefront = this.emails.storefrontUrl;
    if (storefront === undefined) return 'not_configured';
    const found = await this.orders.orderForEmail(orderId);
    if (found === undefined) throw new Error(`No order ${orderId}`);
    const token =
      found.sealedToken === null
        ? undefined
        : this.sealer.open(found.sealedToken.sealed, found.sealedToken.context);
    const base = storefrontLink(storefront, found.locale, `/orders/${found.order.id}`);
    const context: OrderEmailContext = {
      order: found.order,
      locale: found.locale,
      firstName: found.firstName,
      orderUrl: token === undefined ? base : `${base}#token=${encodeURIComponent(token)}`,
      guestWithoutToken: found.guest && token === undefined,
    };
    return this.emails.sendOnce({
      dedupKey: `${eventId}.${template}`,
      template,
      locale: found.locale,
      to: found.email,
      render: () => render(context),
    });
  }
}
