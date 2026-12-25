import type { AwaitingPayment } from './order-access';

/** `ended`: the browser came with a session the API no longer accepts. */
export type CheckoutSession = 'guest' | 'active' | 'ended';

/** The session cookie the browser sent, and the token still in use once the API has answered. */
export function checkoutSession(
  cookie: string | undefined,
  token: string | undefined,
): CheckoutSession {
  if (token !== undefined) return 'active';
  return cookie === undefined || cookie === '' ? 'guest' : 'ended';
}

/**
 * Where checkout sends a visitor whose cart cannot be ordered. A session that ended since the
 * page opened (`first`) comes first: the cart is empty only because it stayed with the account
 * (#430 P15). Then the order waiting for payment (Back from the bank, #334), then the cart.
 */
export function wayBack(
  first: CheckoutSession,
  now: CheckoutSession,
  awaitingPayment: AwaitingPayment | null,
): 'signIn' | 'order' | 'cart' {
  if (now === 'ended' || (first === 'active' && now !== 'active')) return 'signIn';
  return awaitingPayment === null ? 'cart' : 'order';
}
