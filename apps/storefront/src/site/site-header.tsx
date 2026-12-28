import type { Locale } from 'next-intl';
import { useTranslations } from 'next-intl';
import Image from 'next/image';
import type { ReactNode } from 'react';

import { AccountLink } from '../account/account-link';
import { CartLink } from '../cart/cart-link';
import { Link } from '../i18n/navigation';
import type { ShopPicture } from '../shop-files/shop-files';
import { CatalogNavMenu } from './catalog-nav-menu';
import { HeaderSearch } from './header-search';
import { navItems } from './nav-items';
import { SiteMenu } from './site-menu';
import { StickyHeader } from './sticky-header';

/**
 * The site header in design E1 (#349, ADR 0030), with the shop's logo if it has one (#666):
 * - from 1024 px: the shop's name, the main sections, search, "Увійти" and "Кошик · 2";
 * - 768–1023 px: the menu button, the name, search, and account and cart icons;
 * - below 768 px: the same, with search on its own row, so the page never widens (#342).
 * It stays on the screen while the page scrolls (#735).
 */
export function SiteHeader({
  line,
  shopName,
  logo,
  languages,
  onSale,
}: {
  /** The shop's line of information, above everything else. */
  line: ReactNode;
  shopName: string;
  logo: Pick<ShopPicture, 'path' | 'width' | 'height'> | undefined;
  languages: readonly Locale[];
  /** Whether to link to the sale page. */
  onSale: boolean;
}) {
  const t = useTranslations();
  return (
    <StickyHeader line={line}>
      <div className="mx-auto flex max-w-310 flex-wrap items-center gap-x-1 gap-y-2 px-2 py-2 md:gap-x-3 md:px-6 lg:px-8 lg:gap-x-6 lg:py-3">
        <SiteMenu languages={languages} onSale={onSale} />
        <Link
          href="/"
          className="font-heading text-2xl font-semibold max-md:min-w-0 max-md:flex-1 max-md:wrap-anywhere lg:text-[1.75rem]"
        >
          {logo === undefined ? (
            shopName
          ) : (
            <Image
              unoptimized
              preload
              src={logo.path}
              alt={shopName}
              width={logo.width}
              height={logo.height}
              className="h-10 w-auto max-w-full object-contain object-left lg:max-w-60"
            />
          )}
        </Link>
        <nav aria-label={t('Header.nav')} className="hidden lg:block">
          <ul className="flex gap-5 text-[0.9375rem] font-medium">
            {navItems(onSale).map((item) =>
              item.href === '/catalog' ? (
                // The categories open under it (owner, #381); the catalog page no longer lists them.
                <CatalogNavMenu key={item.href} label={t(item.label)} />
              ) : (
                <li key={item.href}>
                  <Link href={item.href} className="underline-offset-4 hover:underline">
                    {t(item.label)}
                  </Link>
                </li>
              ),
            )}
          </ul>
        </nav>
        <HeaderSearch className="order-last basis-full px-2 md:order-none md:min-w-0 md:flex-1 md:basis-auto md:px-0" />
        <AccountLink />
        <CartLink />
      </div>
    </StickyHeader>
  );
}
