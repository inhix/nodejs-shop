import { STORE_PRODUCT_SORTS } from '@shop/contracts';
import type { Locale as SiteLocale, StoreProductList } from '@shop/contracts';
import { Alert, AlertDescription, buttonVariants } from '@shop/ui';
import type { Metadata } from 'next';
import type { Locale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { getPathname, Link } from '../i18n/navigation';
import { Breadcrumbs } from '../seo/breadcrumbs';
import { publicPageMetadata } from '../seo/site-metadata';
import { categoryTrail } from '../seo/structured-data';
import type { CatalogErrorKey } from './catalog-error';
import { catalogErrorKey } from './catalog-error';
import { FiltersForm } from './catalog-forms';
import type { CatalogFilters } from './catalog-params';
import {
  clearSheetParams,
  firstPageParams,
  hasFilters,
  isPlainCatalog,
  nextPageParams,
  parseCatalogParams,
  sheetFilterCount,
  toProductsQuery,
  toSearchParams,
} from './catalog-params';
import { CategoryMenu } from './category-menu';
import { FilterChips } from './filter-chips';
import { FilterSheet } from './filter-sheet';
import { categoryTree } from './category-tree';
import { getCategories, getProducts } from './load-catalog';
import { ProductCard } from './product-card';
import { SortForm } from './sort-form';

type SearchParams = Record<string, string | string[] | undefined>;

interface CatalogPageProps {
  locale: Locale;
  /** Absent on `/catalog`, which lists every product. */
  categorySlug?: string;
  searchParams: SearchParams;
}

/**
 * The page title (the search, else the category, else the catalog), the canonical address and
 * alternates (#338), and `noindex` for a searched, filtered, sorted or later page (decision 4).
 */
export async function catalogMetadata({
  locale,
  categorySlug,
  searchParams,
}: CatalogPageProps): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'Catalog' });
  const { filters } = parseCatalogParams(searchParams);
  const path = categorySlug === undefined ? '/catalog' : (`/catalog/${categorySlug}` as const);
  const seo = publicPageMetadata(path, siteLocale(locale), { indexable: isPlainCatalog(filters) });
  if (filters.q !== undefined) return { title: t('searchTitle', { q: filters.q }), ...seo };
  if (categorySlug !== undefined) {
    const categories = await getCategories(locale);
    const category = categories.ok
      ? categories.data.find((c) => c.slug === categorySlug)
      : undefined;
    if (category !== undefined) return { title: category.name, ...seo };
  }
  return { title: t('title'), ...seo };
}

function siteLocale(locale: string): SiteLocale {
  return locale === 'en' ? 'en' : 'uk';
}

/** `/catalog` and `/catalog/[categorySlug]`: the pages only pass their route values here. */
export async function CatalogPage({ locale, categorySlug, searchParams }: CatalogPageProps) {
  const t = await getTranslations({ locale, namespace: 'Catalog' });
  const { filters, invalid } = parseCatalogParams(searchParams);
  const [categories, products] = await Promise.all([
    getCategories(locale),
    getProducts(toProductsQuery(filters, locale, categorySlug)),
  ]);
  // The category layout already answers 404 for an unknown slug; this catches one deleted since.
  if (!products.ok && products.error.status === 404) notFound();

  const path = categorySlug === undefined ? '/catalog' : `/catalog/${categorySlug}`;
  const action = getPathname({ href: path, locale });
  const category = categories.ok ? categories.data.find((c) => c.slug === categorySlug) : undefined;
  const heading =
    filters.q === undefined ? (category?.name ?? t('title')) : t('searchTitle', { q: filters.q });

  const tree = categories.ok ? categoryTree(categories.data) : null;
  // Sorting by relevance needs a search query; the default is relevance with one, newest without.
  const sorts = STORE_PRODUCT_SORTS.filter(
    (sort) => sort !== 'relevance' || filters.q !== undefined,
  );
  const sort = filters.sort ?? (filters.q === undefined ? 'newest' : 'relevance');
  // The sort form keeps the search and filters; a new sort starts from the first page.
  const rest = toSearchParams({ ...filters, sort: undefined, cursor: undefined });

  return (
    <div className="flex flex-col gap-6">
      {category !== undefined && categories.ok && (
        <Breadcrumbs
          locale={siteLocale(locale)}
          trail={categoryTrail(categories.data, category.slug).map((c) => ({
            name: c.name,
            path: `/catalog/${c.slug}` as const,
          }))}
        />
      )}
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">{heading}</h1>
      <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[15rem_1fr]">
        <aside className="flex flex-col gap-8 max-lg:hidden">
          <CategoryMenu tree={tree} activeSlug={categorySlug} />
          <div className="border-t border-foreground pt-5">
            <FiltersForm action={action} filters={filters} invalid={invalid} idPrefix="sidebar" />
          </div>
        </aside>
        <section aria-label={heading} className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-col gap-3 lg:flex-row-reverse lg:items-start lg:justify-between">
            <div className="grid grid-cols-2 gap-2.5 lg:block lg:w-56 lg:shrink-0">
              <div className="lg:hidden">
                {/* Keyed by the filters, so applying them (a new URL) closes the sheet. */}
                <FilterSheet
                  key={JSON.stringify([categorySlug, filters])}
                  count={sheetFilterCount(filters)}
                >
                  <CategoryMenu tree={tree} activeSlug={categorySlug} />
                  <div className="flex flex-1 flex-col border-t border-foreground pt-5">
                    <FiltersForm
                      action={action}
                      filters={filters}
                      invalid={invalid}
                      idPrefix="sheet"
                      sheet={{ resetHref: { pathname: path, query: clearSheetParams(filters) } }}
                    />
                  </div>
                </FilterSheet>
              </div>
              <SortForm action={action} sorts={sorts} sort={sort} keep={rest} />
            </div>
            <FilterChips path={path} filters={filters} />
          </div>
          {products.ok ? (
            <Results path={path} filters={filters} list={products.data} />
          ) : (
            <LoadError
              errorKey={catalogErrorKey(products.error)}
              firstPage={{ pathname: path, query: firstPageParams(filters) }}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function LoadError({
  errorKey,
  firstPage,
}: {
  errorKey: CatalogErrorKey;
  firstPage: { pathname: string; query: Record<string, string> };
}) {
  const t = useTranslations('Catalog');
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col items-start gap-2">
        {t(`errors.${errorKey}`)}
        {errorKey === 'invalidCursor' && <Link href={firstPage}>{t('pagination.first')}</Link>}
      </AlertDescription>
    </Alert>
  );
}

async function Results({
  path,
  filters,
  list,
}: {
  path: string;
  filters: CatalogFilters;
  list: StoreProductList;
}) {
  const t = await getTranslations('Catalog');
  if (list.items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <h2 className="text-xl font-semibold">{t('empty.title')}</h2>
        <p className="text-muted-foreground">{t('empty.description')}</p>
        {hasFilters(filters) && (
          <Link href={path} className={buttonVariants({ variant: 'outline' })}>
            {t('filters.clear')}
          </Link>
        )}
      </div>
    );
  }
  const next = nextPageParams(filters, list.nextCursor);
  return (
    <div className="flex flex-col gap-6">
      <ul className="grid grid-cols-2 gap-4 max-md:gap-2.5 md:grid-cols-3">
        {list.items.map((product) => (
          <li key={product.id}>
            <ProductCard product={product} />
          </li>
        ))}
      </ul>
      {(next !== null || filters.cursor !== undefined) && (
        <nav aria-label={t('pagination.label')} className="flex justify-center gap-2">
          {filters.cursor !== undefined && (
            <Link
              href={{ pathname: path, query: firstPageParams(filters) }}
              className={buttonVariants({ variant: 'ghost' })}
            >
              {t('pagination.first')}
            </Link>
          )}
          {next !== null && (
            <Link
              href={{ pathname: path, query: next }}
              rel="next"
              className={buttonVariants({ variant: 'outline' })}
            >
              {t('pagination.next')}
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
