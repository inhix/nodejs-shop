import { buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { AccountLink } from '../account/account-link';
import { CartLink } from '../cart/cart-link';
import { Link } from '../i18n/navigation';
import { LanguageSwitcher } from './language-switcher';

export function SiteHeader() {
  const t = useTranslations();
  return (
    <header className="border-b">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4">
        <Link href="/" className="text-lg font-semibold">
          {t('Shop.name')}
        </Link>
        <div className="flex items-center gap-2">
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
