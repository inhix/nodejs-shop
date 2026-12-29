'use client';

import type { ProductSummary, StoreCategory } from '@shop/contracts';
import { cn, formatMoney, Input, perMetre } from '@shop/ui';
import { Clock, Search, TrendingUp, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Form from 'next/form';
import { useSearchParams } from 'next/navigation';
import type { CSSProperties } from 'react';
import { Suspense, useId, useRef, useState } from 'react';

import { useCategoryTotal } from '../catalog/category-total';
import { nameLanguage } from '../catalog/name-language';
import { comboboxKey } from '@shop/ui';
import { getPathname, usePathname, useRouter } from '../i18n/navigation';
import { SmallImage } from '../images/small-image';
import {
  addRecent,
  browserStorage,
  readRecent,
  removeRecent,
  writeRecent,
} from './recent-searches';
import { followQuery } from './search-field';
import type { SearchField } from './search-field';
import { fittingSuggestions, itemKey, searchItems } from './search-items';
import type { SearchItem } from './search-items';
import { useCategories } from './use-categories';
import { usePopularSearches } from './use-popular-searches';
import { useSuggestions } from './use-suggestions';

/** The highlighted row by its key: suggestions that arrive later move rows, not the highlight. */
interface PanelState {
  readonly open: boolean;
  readonly activeKey: string | null;
}

/** The rows the API suggested, which screen readers hear the number of. */
const SUGGESTED_KINDS: ReadonlySet<SearchItem['kind']> = new Set([
  'popular',
  'category',
  'product',
]);

const CLOSED: PanelState = { open: false, activeKey: null };

/**
 * The header's search (#349, #351): a GET form to the catalog, so it works without JavaScript,
 * and with it a combobox whose panel shows the recent and popular searches, the categories and
 * the whole catalog; while typing, a search for the text and the API's suggestions (#395). Below
 * 768 px the panel fills the screen under the field, with "Скасувати" (decision 3). On the
 * catalog the field starts with the current query.
 */
export function HeaderSearch({ className }: { className?: string }) {
  // Reading the query needs the URL, which static pages do not have when they are built: they
  // render the empty field and fill it in the browser.
  return (
    <Suspense fallback={<SearchBox className={className} query="" />}>
      <CurrentSearch className={className} />
    </Suspense>
  );
}

function CurrentSearch({ className }: { className?: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const query = pathname.startsWith('/catalog') ? (params.get('q') ?? '') : '';
  return <SearchBox className={className} query={query} />;
}

function SearchBox({ className, query }: { className?: string; query: string }) {
  const t = useTranslations('Header.search');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [field, setField] = useState<SearchField>({ text: query, query, typed: false });
  // The field follows a navigation to another search. Adjusted while rendering, not with a `key`:
  // a new field would lose the focus and what is being typed.
  if (field.query !== query) setField(followQuery(field, query));
  const text = field.text;
  const [box, setBox] = useState<PanelState>(CLOSED);
  const [recent, setRecent] = useState<string[]>([]);
  const [panelTop, setPanelTop] = useState(0);
  const { categories, load } = useCategories();

  const popular = usePopularSearches(box.open);
  const suggested = useSuggestions(text, box.open);
  const fitting = fittingSuggestions(text, suggested);
  const items = searchItems(text, {
    recent,
    popular,
    categories: categories.status === 'ready' ? categories.items : [],
    suggested,
  });
  const active = items.findIndex((item) => itemKey(item) === box.activeKey);
  const expanded = box.open && items.length > 0;
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const optionId = (index: number) => `${id}-option-${String(index)}`;

  function open() {
    setRecent(readRecent(browserStorage()));
    load();
    // Where the phone's full-screen panel starts: right under the field.
    setPanelTop(Math.round(input.current?.getBoundingClientRect().bottom ?? 0) + 8);
    setBox({ open: true, activeKey: null });
  }

  function close() {
    setBox(CLOSED);
  }

  function remember(searched: string) {
    const next = addRecent(readRecent(browserStorage()), searched);
    writeRecent(browserStorage(), next);
    setRecent(next);
  }

  function forget(searched: string) {
    const next = removeRecent(readRecent(browserStorage()), searched);
    writeRecent(browserStorage(), next);
    setRecent(next);
    setBox((state) => ({ ...state, activeKey: null }));
    input.current?.focus();
  }

  function choose(item: SearchItem) {
    close();
    input.current?.blur();
    switch (item.kind) {
      case 'search':
      case 'recent':
      case 'popular':
        setField((state) => ({ ...state, text: item.query }));
        remember(item.query);
        router.push({ pathname: '/catalog', query: { q: item.query } });
        return;
      case 'category':
        router.push(`/catalog/${item.category.slug}`);
        return;
      case 'product':
        router.push(`/product/${item.product.slug}`);
        return;
      case 'catalog':
        router.push('/catalog');
        return;
    }
  }

  return (
    <Form
      action={getPathname({ href: '/catalog', locale })}
      role="search"
      className={cn('relative', className)}
      onSubmit={() => {
        remember(text);
        close();
        input.current?.blur();
      }}
    >
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <label htmlFor={`${id}-input`} className="sr-only">
            {t('label')}
          </label>
          <Input
            ref={input}
            id={`${id}-input`}
            type="search"
            name="q"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={expanded}
            aria-controls={listId}
            aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
            autoComplete="off"
            value={text}
            placeholder={t('placeholder')}
            maxLength={100}
            className="h-10 pr-10"
            onFocus={open}
            onBlur={() => {
              setField((state) => ({ ...state, typed: false }));
              close();
            }}
            onChange={(event) => {
              const typed = event.target.value;
              setField((state) => ({ ...state, text: typed, typed: true }));
              setBox({ open: true, activeKey: null });
            }}
            onKeyDown={(event) => {
              const current = expanded ? items[active] : undefined;
              if (event.key === 'Delete' && current?.kind === 'recent') {
                event.preventDefault();
                forget(current.query);
                return;
              }
              const action = comboboxKey(event.key, { open: box.open, active }, items.length);
              if (action.kind === 'none') return;
              event.preventDefault();
              if (action.kind === 'move') {
                const next = items[action.state.active];
                setBox({
                  open: action.state.open,
                  activeKey: next === undefined ? null : itemKey(next),
                });
                document
                  .getElementById(optionId(action.state.active))
                  ?.scrollIntoView({ block: 'nearest' });
              } else {
                const picked = items[action.index];
                if (picked !== undefined) choose(picked);
              }
            }}
          />
          <button
            type="submit"
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <Search aria-hidden="true" className="size-4" />
            <span className="sr-only">{t('submit')}</span>
          </button>
        </div>
        {box.open && (
          <button
            type="button"
            className="h-10 px-1 text-sm font-semibold md:hidden"
            onClick={() => {
              close();
              input.current?.blur();
            }}
          >
            {t('cancel')}
          </button>
        )}
      </div>
      <span id={hintId} className="sr-only">
        {t('removeHint')}
      </span>
      {/* Says that suggestions arrived: the focus stays in the field. */}
      <span role="status" className="sr-only">
        {box.open &&
          fitting !== null &&
          t('found', { count: items.filter(({ kind }) => SUGGESTED_KINDS.has(kind)).length })}
      </span>
      {expanded && (
        <div
          // Keeps the focus in the field while the panel is used with the mouse or a finger.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          style={{ '--panel-top': `${String(panelTop)}px` } as CSSProperties}
          className="absolute top-full right-0 z-40 mt-1 w-full border border-foreground bg-background py-2 shadow-lg md:max-h-[calc(100dvh-var(--header-height,4.5rem)-4rem)] md:min-w-96 md:overflow-y-auto max-md:fixed max-md:inset-x-0 max-md:top-(--panel-top) max-md:bottom-0 max-md:mt-0 max-md:overflow-y-auto max-md:overscroll-contain max-md:border-x-0 max-md:border-b-0 max-md:shadow-none"
        >
          <SearchPanel
            items={items}
            active={active}
            listId={listId}
            hintId={hintId}
            optionId={optionId}
            onChoose={choose}
            onForget={forget}
          />
        </div>
      )}
    </Form>
  );
}

const groupHeading =
  'px-3 pt-3 pb-1 font-mono text-xs font-medium tracking-wide text-muted-foreground uppercase';

function SearchPanel({
  items,
  active,
  listId,
  hintId,
  optionId,
  onChoose,
  onForget,
}: {
  items: SearchItem[];
  active: number;
  listId: string;
  hintId: string;
  optionId: (index: number) => string;
  onChoose: (item: SearchItem) => void;
  onForget: (query: string) => void;
}) {
  const t = useTranslations();
  const indexed = items.map((item, index) => ({ item, index }));
  const ofKind = (kind: SearchItem['kind']) => indexed.filter(({ item }) => item.kind === kind);

  const option = ({ item, index }: { item: SearchItem; index: number }) => (
    <li
      key={optionId(index)}
      id={optionId(index)}
      role="option"
      aria-selected={index === active}
      aria-describedby={item.kind === 'recent' ? hintId : undefined}
      onClick={() => {
        onChoose(item);
      }}
      className={cn(
        'flex cursor-pointer items-center gap-3 px-3 py-2 text-[0.9375rem]',
        index === active && 'bg-accent',
      )}
    >
      <OptionContent item={item} />
      {item.kind === 'recent' && (
        // For the mouse and touch; the keyboard's way is the Delete key (the hint above), as an
        // option may not contain a button.
        <span
          aria-hidden="true"
          title={t('Header.search.remove', { query: item.query })}
          className="ml-auto flex size-7 items-center justify-center text-muted-foreground hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation();
            onForget(item.query);
          }}
        >
          <X className="size-4" />
        </span>
      )}
    </li>
  );

  const group = (kind: SearchItem['kind'], heading: string) => {
    const rows = ofKind(kind);
    return (
      rows.length > 0 && (
        <li role="presentation">
          <ul role="group" aria-labelledby={`${listId}-${kind}`}>
            <li role="presentation" id={`${listId}-${kind}`} className={groupHeading}>
              {heading}
            </li>
            {rows.map(option)}
          </ul>
        </li>
      )
    );
  };

  return (
    <ul id={listId} role="listbox" aria-label={t('Header.search.panel')}>
      {ofKind('search').map(option)}
      {group('recent', t('Header.search.recent'))}
      {group('popular', t('Header.search.popular'))}
      {group('category', t('Header.categories'))}
      {group('product', t('Header.search.products'))}
      {ofKind('catalog').map(option)}
    </ul>
  );
}

function OptionContent({ item }: { item: SearchItem }) {
  const t = useTranslations('Header.search');
  switch (item.kind) {
    case 'search':
      return (
        <>
          <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-semibold">{t('searchFor', { query: item.query })}</span>
        </>
      );
    case 'recent':
      return (
        <>
          <Clock aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{item.query}</span>
        </>
      );
    case 'popular':
      return (
        <>
          <TrendingUp aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{item.query}</span>
        </>
      );
    case 'category':
      return <CategoryOption category={item.category} />;
    case 'product':
      return <ProductOption product={item.product} />;
    case 'catalog':
      return <span className="font-semibold underline underline-offset-4">{t('allCatalog')}</span>;
  }
}

const optionNote = 'text-sm text-muted-foreground';

function CategoryOption({ category }: { category: StoreCategory }) {
  const total = useCategoryTotal();
  return (
    <>
      <SmallImage
        url={category.imageUrl}
        copies={category.imageCopies}
        drawnWidth="40px"
        className="size-10"
      />
      <span className="flex min-w-0 flex-col leading-snug">
        <span>{category.name}</span> <span className={optionNote}>{total(category)}</span>
      </span>
    </>
  );
}

function ProductOption({ product }: { product: ProductSummary }) {
  const t = useTranslations('Catalog.product');
  const locale = useLocale();
  const price = `${formatMoney(product.priceFrom, locale)}${product.measure === 'length' ? perMetre(locale) : ''}`;
  return (
    <>
      <SmallImage
        url={product.image?.url ?? null}
        copies={product.image?.copies ?? []}
        drawnWidth="40px"
        className="size-10"
      />
      <span className="flex min-w-0 flex-col leading-snug">
        <span lang={nameLanguage(product, locale)} className="[overflow-wrap:anywhere]">
          {product.name}
        </span>{' '}
        <span className={optionNote}>
          {t('priceFrom', { price })}
          {!product.inStock && ` · ${t('outOfStock')}`}
        </span>
      </span>
    </>
  );
}
