import { countFromCookieHeader } from './cart-cookie';

/** Fired by the cart forms after a change, so the header reads the count cookie again. */
const CART_CHANGED_EVENT = 'shop:cart-changed';

export function announceCartChange(): void {
  window.dispatchEvent(new Event(CART_CHANGED_EVENT));
}

/**
 * For `useSyncExternalStore`: the count is read again after a cart form's change, and when the
 * page comes back into view (another tab may have changed the cart).
 */
export function subscribeToCartCount(onChange: () => void): () => void {
  const onVisible = () => {
    if (document.visibilityState === 'visible') onChange();
  };
  window.addEventListener(CART_CHANGED_EVENT, onChange);
  window.addEventListener('pageshow', onChange);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener(CART_CHANGED_EVENT, onChange);
    window.removeEventListener('pageshow', onChange);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

export function readCartCount(): number | null {
  return countFromCookieHeader(document.cookie);
}

/** On the server the count is unknown: cached pages are the same for everyone. */
export function serverCartCount(): null {
  return null;
}
