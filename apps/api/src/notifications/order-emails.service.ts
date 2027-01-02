import { Inject, Injectable, Logger } from '@nestjs/common';
import { ORDER_STATUSES } from '@shop/contracts';
import type { Locale, Order, OrderStatus } from '@shop/contracts';

import { EmailPhotosReader } from '../catalog/email-photos.reader.js';
import { OrdersService } from '../orders/orders.service.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { AccountContactReader } from '../users/account-contact.reader.js';
import { EmailService } from './email.service.js';
import type { SendOutcome } from './email.service.js';
import type { RenderedEmail } from './templates/format.js';
import type { EmailFrame } from './templates/layout.js';

/** Injection token: opens the sealed guest order tokens (the API's `ORDER_TOKEN_KEY`). */
export const GUEST_TOKEN_OPENER = Symbol('GUEST_TOKEN_OPENER');

/**
 * The order statuses in which each email is still true (#476 U5, #433 R6). Emails can be late or
 * out of order (ADR 0018), and "we are getting it ready" must not reach the customer of a
 * cancelled order. The emails about later steps have been or will be sent on their own.
 */
const TRUE_IN = {
  order_placed: ['pending_payment', 'confirmed', 'paid', 'fulfilling', 'shipped'],
  order_paid: ['paid', 'fulfilling'],
  // Until the parcel is collected and paid for.
  order_switched_to_cod: ['confirmed', 'fulfilling', 'shipped'],
  order_shipped: ['shipped'],
  // Refunds can finish within seconds: these two then leave out the promise of money.
  order_cancelled: ['cancelled', 'refund_pending', 'refunded'],
  return_received: ['refund_pending', 'refunded'],
  order_refunded: ['refunded'],
  // About a payment the order could not use, whatever became of the order.
  payment_excess: ORDER_STATUSES,
} as const satisfies Readonly<Record<string, readonly OrderStatus[]>>;

export type OrderEmailTemplate = keyof typeof TRUE_IN;

/** What every customer order email knows (ADR 0023). */
export interface OrderEmailContext {
  readonly frame: EmailFrame;
  /** The products' photos, by variant; one without is listed without. */
  readonly photos: ReadonlyMap<string, string>;
  readonly order: Order;
  readonly locale: Locale;
  /** `null` unless the address is confirmed (`isConfirmed`). */
  readonly firstName: string | null;
  /** What the customer wrote at checkout (#705); `null` for an unconfirmed address, as the name. */
  readonly customerNote: string | null;
  /** The order page; a guest's carries the token in the fragment while it is kept. */
  readonly orderUrl: string;
  /** A guest whose token is gone: the link opens only in the browser they ordered from. */
  readonly guestWithoutToken: boolean;
}

/**
 * Sends one email about an order to its customer, once per event (ADR 0023, #263, #265), unless
 * the order has moved on (`TRUE_IN`). A guest's
 * link carries their token in the URL fragment, which browsers never send to a server (#236 C3);
 * the token is opened from the sealed copy kept a day after checkout and never logged.
 */
@Injectable()
export class OrderEmails {
  private readonly logger = new Logger(OrderEmails.name);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(GUEST_TOKEN_OPENER) private readonly sealer: TokenSealer,
    @Inject(AccountContactReader) private readonly accounts: AccountContactReader,
    @Inject(EmailPhotosReader) private readonly photos: Pick<EmailPhotosReader, 'photosOf'>,
  ) {}

  /**
   * Whether staff closed the order's parcel (#433 R2): it was lost or not tracked to its end, so an
   * email must not say it came back.
   */
  parcelClosedByStaff(orderId: string): Promise<boolean> {
    return this.orders.hadEvent(orderId, { type: 'parcel_returned', actor: 'staff' });
  }

  async send(
    eventId: string,
    orderId: string,
    template: OrderEmailTemplate,
    render: (context: OrderEmailContext) => RenderedEmail,
  ): Promise<SendOutcome> {
    const storefront = this.emails.storefrontUrl;
    if (storefront === undefined) return 'not_configured';
    const found = await this.orders.orderForEmail(orderId);
    if (found === undefined) throw new Error(`No order ${orderId}`);
    const { status } = found.order;
    const trueIn: readonly OrderStatus[] = TRUE_IN[template];
    if (!trueIn.includes(status)) {
      this.logger.log({ orderId, template, status }, 'Order email no longer true; not sent');
      return 'outdated';
    }
    const token =
      found.sealedToken === null
        ? undefined
        : this.sealer.open(found.sealedToken.sealed, found.sealedToken.context);
    const base = storefrontLink(storefront, found.locale, `/orders/${found.order.id}`);
    const confirmed = await this.isConfirmed(found);
    const context: Omit<OrderEmailContext, 'frame' | 'photos'> = {
      order: found.order,
      locale: found.locale,
      firstName: confirmed ? found.firstName : null,
      customerNote: confirmed ? found.order.customerNote : null,
      orderUrl: token === undefined ? base : `${base}#token=${encodeURIComponent(token)}`,
      guestWithoutToken: found.userId === null && token === undefined,
    };
    return this.emails.sendOnce({
      dedupKey: `${eventId}.${template}`,
      template,
      locale: found.locale,
      to: found.email,
      render: async (frame) =>
        render({ ...context, frame, photos: await this.photosFor(found.order) }),
    });
  }

  /** An email does not wait for its pictures: without them it still says everything. */
  private async photosFor({ id, items }: Order): Promise<ReadonlyMap<string, string>> {
    try {
      return await this.photos.photosOf(items.map(({ variantId }) => variantId));
    } catch (error) {
      this.logger.warn({ err: error, orderId: id }, 'The photos for an email could not be read');
      return new Map();
    }
  }

  /**
   * Whether the customer proved that the order's address is theirs: it is the confirmed one of
   * their account. A guest, or a customer who typed another address, could be writing to a
   * stranger, who must not get a text of theirs from the shop (#476 U4).
   */
  private async isConfirmed(order: { userId: string | null; email: string }): Promise<boolean> {
    if (order.userId === null) return false;
    const account = await this.accounts.contactOf(order.userId);
    return account?.email === order.email && account.confirmedName !== null;
  }
}
