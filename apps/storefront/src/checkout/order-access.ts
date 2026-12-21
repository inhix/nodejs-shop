import 'server-only';
import { ORDER_TOKEN_HEADER, orderSchema } from '@shop/contracts';
import type { Locale, Order } from '@shop/contracts';
import { cookies } from 'next/headers';

import { getApiClient } from '../api-client';
import { load } from '../api-error/api-result';
import type { Loaded } from '../api-error/api-result';
import { getSessionToken } from '../session/session';
import { ORDERS_COOKIE, tokenFor } from './order-cookie';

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
    // A guest order placed before signing in is not the account's: try the guest token too.
    if (mine.ok || mine.error.status !== 404) return mine;
  }
  const token = await orderTokenFromCookie(orderId);
  if (token === undefined) return null;
  return load(orderSchema, () =>
    client.GET('/store/orders/{id}', {
      params: { path: { id: orderId }, query: { locale }, header: { [ORDER_TOKEN_HEADER]: token } },
    }),
  );
}
