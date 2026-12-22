import { buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { AccountLink } from '../account/account-link';
import { CartLink } from '../cart/cart-link';
import { Link } from '../i18n/navigation';
import { LanguageSwitcher } from './language-switcher';

/**
 * The site header: the shop's name and its links. On a narrow phone the links wrap under the
 * name rather than widen the page, which made phones zoom every page out (found in #342).
 */
export function SiteHeader() {
  const t = useTranslations();
  return (
    <header className="border-b">
      <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2">
        <Link href="/" className="text-lg font-semibold">
          {t('Shop.name')}
        </Link>
        <div className="flex flex-wrap items-center gap-1 sm:gap-2">
          <Link href="/catalog" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            {t('Catalog.title')}
          </Link>
          <CartLink />
          <AccountLink />
          <LanguageSwitcher />
        </div>
      </div>
    </header>
  );
}
