import type { CookieWrite } from '@shop/next-session/session-cookie';

/**
 * Guest orders this browser may open (ADR 0028): the last 10 `orderId` and token pairs, httpOnly,
 * written when a guest places an order (#328). Signed-in customers open their orders through the
 * session and need none.
 */
export const ORDERS_COOKIE = '__Host-orders';

/** The most guest orders one browser remembers; the oldest goes first. */
export const MAX_REMEMBERED_ORDERS = 10;

/** Kept this long after the last write. */
export const ORDERS_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

const attributes = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** 43 base64url characters, as `secretTokenSchema` (kept free of Zod for the browser bundle). */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface RememberedOrder {
  readonly orderId: string;
  readonly token: string;
}

/**
 * The pairs in a cookie value, `id.token,id.token`, newest last. Anything malformed is skipped,
 * as the API treats a malformed token as none.
 */
export function parseOrdersCookie(value: string | undefined): RememberedOrder[] {
  if (value === undefined || value === '') return [];
  const orders: RememberedOrder[] = [];
  for (const pair of value.split(',')) {
    const [orderId, token, extra] = pair.split('.');
    if (extra !== undefined || orderId === undefined || token === undefined) continue;
    if (!UUID.test(orderId) || !TOKEN.test(token)) continue;
    orders.push({ orderId, token });
  }
  return orders.slice(-MAX_REMEMBERED_ORDERS);
}

/** The token for one order, or `undefined`. */
export function tokenFor(value: string | undefined, orderId: string): string | undefined {
  return parseOrdersCookie(value).find((order) => order.orderId === orderId)?.token;
}

/** Forgets them all, at sign-out: the next person at this computer cannot open them (#593). */
export function clearedOrdersCookie(): CookieWrite {
  return { name: ORDERS_COOKIE, value: '', options: { ...attributes, maxAge: 0 } };
}

/** The cookie with this order added (or moved to the newest), keeping at most 10. */
export function rememberOrder(value: string | undefined, order: RememberedOrder): CookieWrite {
  const kept = parseOrdersCookie(value).filter((known) => known.orderId !== order.orderId);
  const orders = [...kept, order].slice(-MAX_REMEMBERED_ORDERS);
  return {
    name: ORDERS_COOKIE,
    value: orders.map(({ orderId, token }) => `${orderId}.${token}`).join(','),
    options: { ...attributes, maxAge: ORDERS_COOKIE_MAX_AGE },
  };
}
