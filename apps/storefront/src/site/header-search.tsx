'use client';

import { cn, Input } from '@shop/ui';
import { Clock, Search, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Form from 'next/form';
import { useSearchParams } from 'next/navigation';
import type { CSSProperties } from 'react';
import { Suspense, useId, useRef, useState } from 'react';

import { comboboxKey } from '../forms/combobox';
import type { ComboboxState } from '../forms/combobox';
import { CategoryImage } from '../images/category-image';
import { getPathname, usePathname, useRouter } from '../i18n/navigation';
import {
  addRecent,
  browserStorage,
  readRecent,
  removeRecent,
  writeRecent,
} from './recent-searches';
import { searchItems } from './search-items';
import type { SearchItem } from './search-items';
import { useCategories } from './use-categories';

const CLOSED: ComboboxState = { open: false, active: -1 };

/**
 * The header's search (#349, #351): a GET form to the catalog, so it works without JavaScript,
 * and with it a combobox whose panel shows the recent searches, the categories and the whole
 * catalog (decision 1: while typing, a search for the text and the matches among them). Below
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
  // Keyed by the query, so the field follows a navigation to another search.
  return <SearchBox key={query} className={className} query={query} />;
}

function SearchBox({ className, query }: { className?: string; query: string }) {
  const t = useTranslations('Header.search');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(query);
  const [box, setBox] = useState<ComboboxState>(CLOSED);
  const [recent, setRecent] = useState<string[]>([]);
  const [panelTop, setPanelTop] = useState(0);
  const { categories, load } = useCategories();

  const items = searchItems(text, recent, categories.status === 'ready' ? categories.items : []);
  const expanded = box.open && items.length > 0;
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const optionId = (index: number) => `${id}-option-${String(index)}`;

  function open() {
    setRecent(readRecent(browserStorage()));
    load();
    // Where the phone's full-screen panel starts: right under the field.
    setPanelTop(Math.round(input.current?.getBoundingClientRect().bottom ?? 0) + 8);
    setBox({ open: true, active: -1 });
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
    setBox((state) => ({ ...state, active: -1 }));
    input.current?.focus();
  }

  function choose(item: SearchItem) {
    close();
    input.current?.blur();
    switch (item.kind) {
      case 'search':
      case 'recent':
        setText(item.query);
        remember(item.query);
        router.push({ pathname: '/catalog', query: { q: item.query } });
        return;
      case 'category':
        router.push(`/catalog/${item.slug}`);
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
            aria-activedescendant={expanded && box.active >= 0 ? optionId(box.active) : undefined}
            autoComplete="off"
            value={text}
            placeholder={t('placeholder')}
            maxLength={100}
            className="h-10 pr-10"
            onFocus={open}
            onBlur={close}
            onChange={(event) => {
              setText(event.target.value);
              setBox({ open: true, active: -1 });
            }}
            onKeyDown={(event) => {
              const active = expanded ? items[box.active] : undefined;
              if (event.key === 'Delete' && active?.kind === 'recent') {
                event.preventDefault();
                forget(active.query);
                return;
              }
              const action = comboboxKey(event.key, box, items.length);
              if (action.kind === 'none') return;
              event.preventDefault();
              if (action.kind === 'move') setBox(action.state);
              else {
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
      {expanded && (
        <div
          // Keeps the focus in the field while the panel is used with the mouse or a finger.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          style={{ '--panel-top': `${String(panelTop)}px` } as CSSProperties}
          className="absolute top-full right-0 z-40 mt-1 w-full border border-foreground bg-background py-2 shadow-lg md:min-w-96 max-md:fixed max-md:inset-x-0 max-md:top-(--panel-top) max-md:bottom-0 max-md:mt-0 max-md:overflow-y-auto max-md:border-x-0 max-md:border-b-0 max-md:shadow-none"
        >
          <SearchPanel
            items={items}
            active={box.active}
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
  const recent = indexed.filter(({ item }) => item.kind === 'recent');
  const categories = indexed.filter(({ item }) => item.kind === 'category');
  const others = (kind: SearchItem['kind']) => indexed.filter(({ item }) => item.kind === kind);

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

  return (
    <ul id={listId} role="listbox" aria-label={t('Header.search.panel')}>
      {others('search').map(option)}
      {recent.length > 0 && (
        <li role="presentation">
          <ul role="group" aria-labelledby={`${listId}-recent`}>
            <li role="presentation" id={`${listId}-recent`} className={groupHeading}>
              {t('Header.search.recent')}
            </li>
            {recent.map(option)}
          </ul>
        </li>
      )}
      {categories.length > 0 && (
        <li role="presentation">
          <ul role="group" aria-labelledby={`${listId}-categories`}>
            <li role="presentation" id={`${listId}-categories`} className={groupHeading}>
              {t('Header.categories')}
            </li>
            {categories.map(option)}
          </ul>
        </li>
      )}
      {others('catalog').map(option)}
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
    case 'category':
      return (
        <>
          <CategoryImage src={item.imageUrl} sizes="40px" className="size-10" />
          <span>{item.name}</span>
        </>
      );
    case 'catalog':
      return <span className="font-semibold underline underline-offset-4">{t('allCatalog')}</span>;
  }
}
