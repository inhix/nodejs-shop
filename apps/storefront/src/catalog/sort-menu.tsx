'use client';

import type { StoreProductSort } from '@shop/contracts';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@shop/ui';
import { Check, ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type { CatalogQuery } from './catalog-params';

import { Link } from '../i18n/navigation';

export interface SortOption {
  sort: StoreProductSort;
  /** The page's query in this order: the filters and the search kept, from the first page. */
  query: CatalogQuery;
}

/**
 * The sort above the results (#357, replacing a native `<select>` the browser drew itself): a
 * button with the current order that opens a menu of links, one per order, the current one
 * ticked. The links work like any other; without JavaScript the same links show as a list.
 */
export function SortMenu({
  path,
  current,
  options,
}: {
  path: string;
  current: StoreProductSort;
  options: readonly SortOption[];
}) {
  const t = useTranslations('Catalog');
  const label = t(`sort.${current}`);
  return (
    <>
      {/* Not modal: the rest of the page stays readable and focusable while it is open, as for
          any dropdown; it still closes on Escape or a click outside. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            aria-label={`${t('filters.sort')}: ${label}`}
            className="h-10 w-full justify-between px-3 text-[0.9375rem] font-normal"
          >
            {label}
            <ChevronDown aria-hidden="true" className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-(--radix-dropdown-menu-trigger-width) border border-foreground p-1 shadow-lg ring-0"
        >
          {options.map((option) => (
            <DropdownMenuItem key={option.sort} asChild>
              <Link
                href={{ pathname: path, query: option.query }}
                aria-current={option.sort === current ? 'true' : undefined}
                className="flex cursor-pointer items-center justify-between gap-4 px-3 py-2 text-[0.9375rem] focus:bg-accent"
              >
                {t(`sort.${option.sort}`)}
                {option.sort === current && (
                  <Check aria-hidden="true" className="size-4 text-primary" />
                )}
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <noscript>
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          {options.map((option) => (
            <li key={option.sort}>
              <Link
                href={{ pathname: path, query: option.query }}
                className="underline underline-offset-4"
              >
                {t(`sort.${option.sort}`)}
              </Link>
            </li>
          ))}
        </ul>
      </noscript>
    </>
  );
}
