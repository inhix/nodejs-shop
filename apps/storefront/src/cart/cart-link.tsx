'use client';

import { buttonVariants } from '@shop/ui';
import { ShoppingCart } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';

import { Link, usePathname } from '../i18n/navigation';
import { readCartCount, subscribeToCookieHints, unknownOnServer } from '../site/cookie-hints';

/**
 * The header's link to the cart with the number of items, read from the `cart-count` cookie in
 * the browser (ADR 0028, Amendments): the server renders the link without a number, so pages
 * stay cached and the same for everyone. Its name is "Кошик" with the count after it.
 */
export function CartLink() {
  const t = useTranslations('Header');
  // Read on every navigation too: sign-in merges the cart and redirects without a reload.
  usePathname();
  const count = useSyncExternalStore(subscribeToCookieHints, readCartCount, unknownOnServer);
  const shown = count !== null && count > 0 ? count : null;
  return (
    <Link href="/cart" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
      <ShoppingCart aria-hidden="true" />
      <span>{t('cart')}</span>
      {/* The count for screen readers after the visible "Кошик", so the link's name starts with
          its visible text (WCAG 2.5.3, found by axe in #342); the badge itself is hidden. */}
      {shown !== null && <span className="sr-only">{t('cartItems', { count: shown })}</span>}
      {shown !== null && (
        <span
          aria-hidden="true"
          className="min-w-5 rounded-full bg-primary px-1.5 text-center text-xs leading-5 text-primary-foreground"
        >
          {shown > 99 ? '99+' : shown}
        </span>
      )}
    </Link>
  );
}
