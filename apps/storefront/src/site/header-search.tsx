'use client';

import { Input } from '@shop/ui';
import { Search } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Form from 'next/form';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { getPathname, usePathname } from '../i18n/navigation';

/**
 * The header's search (#349): a GET form to the catalog, so it works without JavaScript and a
 * search starts from the first page with the default sort. On the catalog the field shows the
 * current query. Suggestions and recent searches come in D2b (#346).
 */
export function HeaderSearch({ className }: { className?: string }) {
  // Reading the query needs the URL, which static pages do not have when they are built: they
  // render the empty field and fill it in the browser.
  return (
    <Suspense fallback={<SearchForm className={className} query="" />}>
      <CurrentSearch className={className} />
    </Suspense>
  );
}

function CurrentSearch({ className }: { className?: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const query = pathname.startsWith('/catalog') ? (params.get('q') ?? '') : '';
  return <SearchForm className={className} query={query} />;
}

function SearchForm({ className, query }: { className?: string; query: string }) {
  const t = useTranslations('Header.search');
  const locale = useLocale();
  return (
    <Form action={getPathname({ href: '/catalog', locale })} role="search" className={className}>
      <div className="relative">
        <label htmlFor="site-search" className="sr-only">
          {t('label')}
        </label>
        {/* Keyed by the query, so the field follows a client navigation to another search. */}
        <Input
          key={query}
          id="site-search"
          type="search"
          name="q"
          defaultValue={query}
          placeholder={t('placeholder')}
          maxLength={100}
          className="h-10 pr-10"
        />
        <button
          type="submit"
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
        >
          <Search aria-hidden="true" className="size-4" />
          <span className="sr-only">{t('submit')}</span>
        </button>
      </div>
    </Form>
  );
}
