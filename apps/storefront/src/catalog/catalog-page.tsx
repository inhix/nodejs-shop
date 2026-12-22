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
import { FiltersForm, SearchForm } from './catalog-forms';
import type { CatalogFilters } from './catalog-params';
import {
  firstPageParams,
  hasFilters,
  isPlainCatalog,
  nextPageParams,
  parseCatalogParams,
  toProductsQuery,
} from './catalog-params';
import { CategoryMenu } from './category-menu';
import { categoryTree } from './category-tree';
import { getCategories, getProducts } from './load-catalog';
import { ProductCard } from './product-card';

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
      <h1 className="text-3xl font-semibold">{heading}</h1>
      <SearchForm action={action} filters={filters} />
      <div className="grid gap-8 md:grid-cols-[14rem_1fr]">
        <aside className="flex flex-col gap-6">
          <CategoryMenu
            tree={categories.ok ? categoryTree(categories.data) : null}
            activeSlug={categorySlug}
          />
          <FiltersForm action={action} filters={filters} invalid={invalid} />
        </aside>
        <section aria-label={heading}>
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
      <ul className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-4">
        {list.items.map((product) => (
          <li key={product.id}>
            <ProductCard product={product} />
          </li>
        ))}
      </ul>
      {(next !== null || filters.cursor !== undefined) && (
        <nav aria-label={t('pagination.label')} className="flex gap-2">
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
