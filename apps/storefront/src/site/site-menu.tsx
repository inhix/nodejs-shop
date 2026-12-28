'use client';

import { Button, Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from '@shop/ui';
import { Menu } from 'lucide-react';
import type { Locale } from 'next-intl';
import { useLocale, useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';

import { signOut } from '../account/auth-actions';
import { categoryTree } from '../catalog/category-tree';
import { Link, usePathname } from '../i18n/navigation';
import { readSignedIn, subscribeToCookieHints, unknownOnServer } from './cookie-hints';
import { LanguageSwitcher } from './language-switcher';
import { navItems } from './nav-items';
import type { CategoriesState } from './use-categories';
import { useCategories } from './use-categories';

const linkStyle = 'block py-2 underline-offset-4 hover:underline';

/**
 * The menu below 1024 px (#349): a full-screen panel with the main sections, the categories,
 * the account and the language. The categories load from `/api/categories` when the menu first
 * opens (decision 5), so no page waits for them. A navigation closes the menu: the links close
 * it, and the panel is keyed by the path for anything else that moves the page (signing out).
 */
export function SiteMenu({ languages, onSale }: { languages: readonly Locale[]; onSale: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const pathname = usePathname();
  const signedIn = useSyncExternalStore(subscribeToCookieHints, readSignedIn, unknownOnServer);
  const { categories, load: loadCategories } = useCategories();

  return (
    <Dialog
      key={pathname}
      onOpenChange={(open) => {
        if (open) loadCategories();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" className="h-10 px-2 lg:hidden">
          <Menu aria-hidden="true" className="size-5" />
          <span className="sr-only">{t('Header.menu')}</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        closeLabel={t('Header.closeMenu')}
        aria-describedby={undefined}
        className="top-0 left-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col gap-6 overflow-y-auto p-4 text-base ring-0 sm:max-w-none"
      >
        <DialogTitle className="font-heading text-xl font-semibold">{t('Header.menu')}</DialogTitle>
        <nav aria-label={t('Header.nav')}>
          <ul className="border-t border-foreground font-semibold">
            {navItems(onSale).map((item) => (
              <li key={item.href} className="border-b">
                <DialogClose asChild>
                  <Link href={item.href} className={`${linkStyle} py-3`}>
                    {t(item.label)}
                  </Link>
                </DialogClose>
              </li>
            ))}
          </ul>
        </nav>
        <section aria-labelledby="menu-categories" className="flex flex-col gap-2">
          <h2
            id="menu-categories"
            className="font-mono text-xs font-medium tracking-wide text-muted-foreground uppercase"
          >
            {t('Header.categories')}
          </h2>
          <MenuCategories categories={categories} />
        </section>
        <section className="mt-auto flex flex-col gap-4 border-t pt-4">
          {signedIn === true ? (
            <div className="flex items-center justify-between gap-4">
              <DialogClose asChild>
                <Link href="/account" className={`${linkStyle} font-semibold`}>
                  {t('Header.account')}
                </Link>
              </DialogClose>
              <form action={signOut}>
                <input type="hidden" name="locale" value={locale} />
                <Button type="submit" variant="outline">
                  {t('Header.signOut')}
                </Button>
              </form>
            </div>
          ) : (
            <DialogClose asChild>
              <Link href="/login" className={`${linkStyle} font-semibold`}>
                {t('Header.signIn')}
              </Link>
            </DialogClose>
          )}
          <LanguageSwitcher languages={languages} className="text-sm text-muted-foreground" />
        </section>
      </DialogContent>
    </Dialog>
  );
}

function MenuCategories({ categories }: { categories: CategoriesState }) {
  const t = useTranslations('Header');
  if (categories.status === 'error') {
    return (
      <p className="text-sm text-muted-foreground">
        {t('categoriesError')}{' '}
        <DialogClose asChild>
          <Link href="/catalog" className="underline underline-offset-4">
            {t('openCatalog')}
          </Link>
        </DialogClose>
      </p>
    );
  }
  if (categories.status !== 'ready') {
    return <div className="h-24 animate-pulse bg-muted" aria-hidden="true" />;
  }
  return (
    <ul>
      {categoryTree(categories.items).map((category) => (
        <li key={category.id}>
          <DialogClose asChild>
            <Link href={`/catalog/${category.slug}`} className={linkStyle}>
              {category.name}
            </Link>
          </DialogClose>
          {category.children.length > 0 && (
            <ul className="border-l pl-4 text-sm">
              {category.children.map((child) => (
                <li key={child.id}>
                  <DialogClose asChild>
                    <Link href={`/catalog/${child.slug}`} className={linkStyle}>
                      {child.name}
                    </Link>
                  </DialogClose>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}
