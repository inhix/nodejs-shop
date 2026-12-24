import 'server-only';
import { ORDER_TOKEN_HEADER, orderListSchema, orderSchema } from '@shop/contracts';
import type { Locale, Order } from '@shop/contracts';
import { cookies } from 'next/headers';

import { getApiClient } from '../api-client';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { getSessionToken } from '@shop/next-session/session';
import { ORDERS_COOKIE, parseOrdersCookie, tokenFor } from './order-cookie';

/** The guest token this browser keeps for an order (ADR 0028), or `undefined`. */
export async function orderTokenFromCookie(orderId: string): Promise<string | undefined> {
  return tokenFor((await cookies()).get(ORDERS_COOKIE)?.value, orderId);
}

/**
 * An order the visitor may see (#328): a signed-in customer's through the session, a guest's
 * through the token this browser kept at checkout. `null` when this browser has neither; the
 * page then points to the email's link.
 */
export async function getOrder(orderId: string, locale: Locale): Promise<Loaded<Order> | null> {
  const client = await getApiClient();
  if ((await getSessionToken()) !== undefined) {
    const mine = await load(orderSchema, () =>
      client.GET('/me/orders/{id}', { params: { path: { id: orderId }, query: { locale } } }),
    );
    // Try the guest token too: an order placed before signing in is not the account's (404), and
    // a session ended elsewhere (401) leaves the visitor a guest (#430 P4).
    if (mine.ok || (mine.error.status !== 404 && !sessionEnded(mine))) return mine;
  }
  const token = await orderTokenFromCookie(orderId);
  if (token === undefined) return null;
  return load(orderSchema, () =>
    client.GET('/store/orders/{id}', {
      params: { path: { id: orderId }, query: { locale }, header: { [ORDER_TOKEN_HEADER]: token } },
    }),
  );
}

/** An order still waiting for its card payment: where checkout sends the visitor back to. */
export interface AwaitingPayment {
  readonly id: string;
  readonly number: number;
}

/**
 * The newest order this visitor placed, if it is still waiting for its card payment (#334):
 * Back from the bank's page lands on checkout with the cart already emptied, and should show
 * that order rather than an empty cart. A signed-in customer's newest order from the account;
 * a guest's newest from the orders cookie. `null` otherwise, or when the API cannot say.
 */
export async function latestAwaitingPayment(locale: Locale): Promise<AwaitingPayment | null> {
  if ((await getSessionToken()) !== undefined) {
    const client = await getApiClient();
    const mine = await load(orderListSchema, () =>
      client.GET('/me/orders', { params: { query: { limit: 1 } } }),
    );
    if (!sessionEnded(mine)) {
      const newest = mine.ok ? mine.data.items[0] : undefined;
      return newest !== undefined && awaiting(newest)
        ? { id: newest.id, number: newest.number }
        : null;
    }
  }
  const newest = parseOrdersCookie((await cookies()).get(ORDERS_COOKIE)?.value).at(-1);
  if (newest === undefined) return null;
  const order = await getOrder(newest.orderId, locale);
  return order?.ok === true && awaiting(order.data)
    ? { id: order.data.id, number: order.data.number }
    : null;
}

/** The API no longer accepts this browser's session, e.g. ended from another device. */
function sessionEnded(answer: Loaded<unknown>): boolean {
  return !answer.ok && answer.error.status === 401;
}

function awaiting(order: Pick<Order, 'status' | 'paymentMethod'>): boolean {
  return order.status === 'pending_payment' && order.paymentMethod === 'card';
}
