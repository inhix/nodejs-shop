import type { Locale, Order } from '@shop/contracts';

import { INTL_LOCALES } from '../i18n/intl-locales';

/** What the order page offers for an order as it is now (#334). The API decides in the end. */
export interface OrderPageActions {
  /** "Оплатити": a card order still waiting for its payment. */
  readonly pay: boolean;
  /**
   * "Оплатити при отриманні" (decision 4): as `pay`, only to a branch (lockers
   * take no COD), and not for samples alone (ADR 0034).
   */
  readonly switchToCod: boolean;
  /** "Скасувати замовлення": waiting for its card payment, or a confirmed COD order. */
  readonly cancel: boolean;
  /** "Купити знову" (decision 5): any finished order. */
  readonly buyAgain: boolean;
  /**
   * Re-check the order for a while, the actions hidden (decision 2): the customer just came back
   * from the bank's page (`?from=bank`, ADR 0019) and it reported no decline, or the bank says
   * it is processing a payment. Its confirmation may be on its way.
   */
  readonly waitForBank: boolean;
}

const FINISHED: readonly Order['status'][] = ['cancelled', 'completed', 'refunded', 'returned'];

export function orderPageActions(
  order: Pick<Order, 'status' | 'paymentMethod' | 'payment' | 'delivery'> & {
    readonly items: readonly Pick<Order['items'][number], 'kind'>[];
  },
  fromBank = false,
): OrderPageActions {
  const state = order.payment.state;
  const pay = order.status === 'pending_payment' && order.paymentMethod === 'card';
  return {
    pay,
    switchToCod:
      pay &&
      order.delivery?.kind === 'branch' &&
      order.items.some((item) => item.kind === 'product'),
    cancel: pay || (order.status === 'confirmed' && order.paymentMethod === 'cod'),
    buyAgain: FINISHED.includes(order.status),
    waitForBank: pay && (state === 'in_progress' || (fromBank && state === 'not_started')),
  };
}

/**
 * How the payment stands, for the line under the order's status. None for a cancelled order, as
 * nobody will pay it any more, unless money was taken: then where it is (#430 P8).
 */
export function paymentLine(
  order: Pick<Order, 'status' | 'payment'>,
): Order['payment']['state'] | null {
  const { state } = order.payment;
  const moneyBack = state === 'refund_pending' || state === 'refunded';
  return order.status === 'cancelled' && !moneyBack ? null : state;
}

/** A moment of the order's history, in Kyiv: "22.12.2026, 14:05". */
export function orderTime(at: string, locale: Locale): string {
  return new Intl.DateTimeFormat(INTL_LOCALES[locale], {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Kyiv',
  }).format(new Date(at));
}

/** Message keys under `Order.errors` for the order page's refusals. */
export type OrderErrorKey =
  | 'notCancellable'
  | 'notSwitchable'
  | 'paymentInProgress'
  | 'codLimit'
  | 'codUnavailable'
  | 'nothingAdded'
  | 'lengthChanged'
  | 'lessInStock'
  | 'cartFull'
  | 'codAtLocker'
  | 'notFound'
  | 'tooMany'
  | 'busy'
  | 'generic';

const KEYS: Readonly<Record<string, OrderErrorKey>> = {
  order_not_cancellable: 'notCancellable',
  order_not_switchable: 'notSwitchable',
  payment_in_progress: 'paymentInProgress',
  cod_limit: 'codLimit',
  cod_unavailable: 'codUnavailable',
  nothing_added: 'nothingAdded',
  invalid_quantity: 'lengthChanged',
  insufficient_stock: 'lessInStock',
  cart_limit: 'cartFull',
  cod_not_available_at_locker: 'codAtLocker',
  not_found: 'notFound',
  rate_limited: 'tooMany',
  database_busy: 'busy',
  unavailable: 'busy',
};

export function orderErrorKey(code: string): OrderErrorKey {
  return KEYS[code] ?? 'generic';
}
