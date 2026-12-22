import { signedInFromCookieHeader } from '@shop/next-session/session-cookie';

import { countFromCookieHeader } from '../cart/cart-cookie';

/**
 * The header's cookie hints (ADR 0028, Amendments): the cart count and whether this browser is
 * signed in, read in the browser so cached pages stay cached. Never trusted for anything else.
 */

/** Fired by the cart forms after a change, so the header reads the count again. */
const CART_CHANGED_EVENT = 'shop:cart-changed';

export function announceCartChange(): void {
  window.dispatchEvent(new Event(CART_CHANGED_EVENT));
}

/** The Cookie Store API's `change` event, where the browser has it. */
interface CookieStoreLike {
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

/**
 * For `useSyncExternalStore`: read the cookies again after a cart form's change, when a cookie
 * changes (Cookie Store API: sign-in and sign-out redirect without reloading the page), and when
 * the page comes back into view (another tab may have changed them). The header components also
 * render again on every navigation, which reads them too.
 */
export function subscribeToCookieHints(onChange: () => void): () => void {
  const onVisible = () => {
    if (document.visibilityState === 'visible') onChange();
  };
  const store = (window as { cookieStore?: CookieStoreLike }).cookieStore;
  window.addEventListener(CART_CHANGED_EVENT, onChange);
  window.addEventListener('pageshow', onChange);
  document.addEventListener('visibilitychange', onVisible);
  store?.addEventListener('change', onChange);
  return () => {
    window.removeEventListener(CART_CHANGED_EVENT, onChange);
    window.removeEventListener('pageshow', onChange);
    document.removeEventListener('visibilitychange', onVisible);
    store?.removeEventListener('change', onChange);
  };
}

export function readCartCount(): number | null {
  return countFromCookieHeader(document.cookie);
}

export function readSignedIn(): boolean {
  return signedInFromCookieHeader(document.cookie);
}

/** On the server neither is known: cached pages are the same for everyone. */
export function unknownOnServer(): null {
  return null;
}
