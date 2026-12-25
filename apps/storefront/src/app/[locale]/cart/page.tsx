import { UNAVAILABLE_CODE } from '@shop/next-session/api-error';
import type { Metadata } from 'next';
import { Alert, AlertDescription } from '@shop/ui';
import { getLocale, getTranslations } from 'next-intl/server';

import { CartUnavailable, CartView } from '../../../cart/cart-view';
import { getCart } from '../../../cart/load-cart';
import { parseSkipped } from '../../../cart/reorder';
import { ReorderNotice } from '../../../cart/reorder-notice';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Cart' });
  // A visitor's own page: nothing for search engines (#307, decision 13).
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** The visitor's cart (#312). Rendered per request: it reads the cart and session cookies. */
export default async function CartPage({ searchParams }: PageProps<'/[locale]/cart'>) {
  const locale = await getLocale();
  const t = await getTranslations({ locale, namespace: 'Cart' });
  const loaded = await getCart(locale);
  // Sent back from checkout (#326): the cart was empty or had lines that cannot be ordered.
  const query = await searchParams;
  const fromCheckout = query.from === 'checkout';
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('title')}
      </h1>
      {fromCheckout && (
        <Alert role="status">
          <AlertDescription>{t('backFromCheckout')}</AlertDescription>
        </Alert>
      )}
      {query.from === 'reorder' && <ReorderNotice skipped={parseSkipped(query)} />}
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
