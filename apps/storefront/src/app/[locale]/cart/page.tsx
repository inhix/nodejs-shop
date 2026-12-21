import { UNAVAILABLE_CODE } from '@shop/next-session/api-error';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { CartUnavailable, CartView } from '../../../cart/cart-view';
import { getCart } from '../../../cart/load-cart';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Cart' });
  // A visitor's own page: nothing for search engines (#307, decision 13).
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** The visitor's cart (#312). Rendered per request: it reads the cart and session cookies. */
export default async function CartPage() {
  const locale = await getLocale();
  const t = await getTranslations({ locale, namespace: 'Cart' });
  const loaded = await getCart(locale);
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-3xl font-semibold">{t('title')}</h1>
      {loaded.ok ? (
        <CartView cart={loaded.data} locale={locale} />
      ) : (
        <CartUnavailable
          messageKey={loaded.error.code === UNAVAILABLE_CODE ? 'unavailable' : 'generic'}
        />
      )}
    </div>
  );
}
