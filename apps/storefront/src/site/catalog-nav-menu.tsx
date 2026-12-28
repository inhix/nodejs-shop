'use client';

import { cn } from '@shop/ui';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';

import { categoryTree } from '../catalog/category-tree';
import { Link } from '../i18n/navigation';
import { useCategories } from './use-categories';

/** How long the panel waits before closing once the mouse leaves: room to cross the gap. */
const CLOSE_DELAY_MS = 150;

/**
 * "Каталог" in the header from 1024 px, with the categories under it (owner, #381), as the WAI
 * disclosure navigation pattern draws it: the word stays a link to the catalog, a mouse opens
 * the panel by hovering, and the arrow beside it opens it for keyboards and touch screens (a
 * tablet in landscape has the wide header but no hover). Escape, a click outside, leaving with
 * the focus or choosing a link closes it. The categories load on the first opening, like the
 * phone menu's, so no page waits for them.
 */
export function CatalogNavMenu({ label }: { label: string }) {
  const t = useTranslations('Header');
  const tCatalog = useTranslations('Catalog');
  const { categories, load } = useCategories();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLLIElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = () => {
    clearTimeout(closing.current);
    load();
    setOpen(true);
  };
  const hideSoon = () => {
    clearTimeout(closing.current);
    closing.current = setTimeout(() => {
      setOpen(false);
    }, CLOSE_DELAY_MS);
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
    };
  }, [open]);

  useEffect(
    () => () => {
      clearTimeout(closing.current);
    },
    [],
  );

  const linkStyle = 'block py-1 underline-offset-4 hover:underline';
  return (
    <li
      ref={root}
      className="relative flex items-center gap-0.5"
      onMouseEnter={show}
      onMouseLeave={hideSoon}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          setOpen(false);
          toggle.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (!root.current?.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Link href="/catalog" className="underline-offset-4 hover:underline">
        {label}
      </Link>
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={t('categories')}
        onClick={() => {
          if (open) setOpen(false);
          else show();
        }}
        className="flex size-6 items-center justify-center"
      >
        <ChevronDown
          aria-hidden="true"
          className={cn('size-4 transition-transform', open && 'rotate-180')}
        />
      </button>
      {/* The header stays on the screen, so a list taller than it scrolls by itself (#735).
          The top padding bridges the gap to the panel, so the mouse can cross it. */}
      <div
        id={panelId}
        hidden={!open}
        className="absolute top-full left-0 z-50 pt-3"
        // A link chosen in the panel closes it (with the mouse or the keyboard, both click).
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('a') !== null) {
            setOpen(false);
          }
        }}
      >
        <div className="max-h-[calc(100dvh-var(--header-height,4.5rem)-4rem)] w-[min(46rem,calc(100vw-4rem))] overflow-y-auto overscroll-contain border border-foreground bg-background p-6 shadow-lg">
          <Link
            href="/catalog"
            className="mb-4 inline-block font-semibold underline-offset-4 hover:underline"
          >
            {tCatalog('allProducts')}
          </Link>
          {categories.status === 'error' ? (
            <p className="text-sm text-muted-foreground">{t('categoriesError')}</p>
          ) : categories.status !== 'ready' ? (
            <div className="h-24 animate-pulse bg-muted" aria-hidden="true" />
          ) : (
            // Columns, not a grid: a category with many subcategories does not push a whole row down.
            <ul className="columns-3 gap-x-8">
              {categoryTree(categories.items).map((category) => (
                <li key={category.id} className="mb-5 break-inside-avoid">
                  <Link
                    href={`/catalog/${category.slug}`}
                    className={cn(linkStyle, 'font-semibold')}
                  >
                    {category.name}
                  </Link>
                  {category.children.length > 0 && (
                    <ul className="text-sm text-muted-foreground">
                      {category.children.map((child) => (
                        <li key={child.id}>
                          <Link
                            href={`/catalog/${child.slug}`}
                            className={cn(linkStyle, 'hover:text-foreground')}
                          >
                            {child.name}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </li>
  );
}
