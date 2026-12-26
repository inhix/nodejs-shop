import type { Cart, CartLine } from '@shop/contracts';
import type { CookieWrite } from '@shop/next-session/session-cookie';

/** The guest cart's token: kept by this server only, never readable by page scripts (ADR 0028). */
export const CART_COOKIE = '__Host-cart';

/**
 * How many items the cart holds, for the header (ADR 0028, Amendments). Readable by page
 * scripts on purpose: it is only a number, and reading it in the browser keeps cached pages
 * cached. Never trusted for anything: the cart itself always comes from the API.
 */
export const CART_COUNT_COOKIE = '__Host-cart-count';

/** The API keeps a guest cart this long after its last change (`GUEST_CART_LIFETIME_MS`). */
export const CART_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

// `__Host-`: Secure, Path=/ and no Domain, or browsers refuse the cookie.
const tokenAttributes = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

/**
 * The items across the cart's lines, as shops count them (2 + 1 pieces shows "3"); a fabric line
 * counts once, whatever its length (ADR 0032), as the API counts an order's items.
 */
export function cartItemCount(cart: {
  lines: readonly Pick<CartLine, 'measure' | 'quantity'>[];
}): number {
  return cart.lines.reduce(
    (total, line) => total + (line.measure === 'length' ? 1 : line.quantity),
    0,
  );
}

/**
 * The cookies to write after a cart change the API accepted. `token` is the guest cart's token,
 * the new one when the API just created the cart; `undefined` for a signed-in customer, whose
 * cart follows the session. Both cookies live as long as a guest cart, renewed by every change.
 */
export function cartCookies(token: string | undefined, cart: Pick<Cart, 'lines'>): CookieWrite[] {
  const count: CookieWrite = {
    name: CART_COUNT_COOKIE,
    value: String(cartItemCount(cart)),
    // Readable in the browser, but the same rules otherwise.
    options: { ...tokenAttributes, httpOnly: false, maxAge: CART_COOKIE_MAX_AGE },
  };
  if (token === undefined) return [count];
  return [
    {
      name: CART_COOKIE,
      value: token,
      options: { ...tokenAttributes, maxAge: CART_COOKIE_MAX_AGE },
    },
    count,
  ];
}

/**
 * The guest token removed once its cart was merged into a customer's (#314): the API deleted
 * that cart. Same attributes, or browsers ignore the removal of a `__Host-` cookie.
 */
export function clearedCartTokenCookie(): CookieWrite {
  return { name: CART_COOKIE, value: '', options: { ...tokenAttributes, maxAge: 0 } };
}

/** The header's count removed at sign-out: the cart stays with the account. */
export function clearedCartCountCookie(): CookieWrite {
  return {
    name: CART_COUNT_COOKIE,
    value: '',
    options: { ...tokenAttributes, httpOnly: false, maxAge: 0 },
  };
}

/**
 * The count from the `__Host-cart-count` cookie in a `document.cookie` string, or `null` when there is
 * none or it is not a plain non-negative number.
 */
export function countFromCookieHeader(header: string): number | null {
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== CART_COUNT_COOKIE) continue;
    const value = rest.join('=');
    return /^\d{1,6}$/.test(value) ? Number(value) : null;
  }
  return null;
}
