import { searchDescriptionFrom, STORE_PRODUCT_SORTS } from '@shop/contracts';
import type { StoreProductList } from '@shop/contracts';
import { Alert, AlertDescription, buttonVariants, cn } from '@shop/ui';
import { plainRichText, RichText } from '@shop/ui/rich-text';
import type { Metadata } from 'next';
import type { Locale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { getPathname, Link } from '../i18n/navigation';
import { ExpandableText } from '../product/expandable-text';
import { Breadcrumbs } from '../seo/breadcrumbs';
import { getPublicCategories, hasSales } from '../seo/public-catalog';
import { publicPageMetadata, sharedLink } from '../seo/site-metadata';
import { categoryTrail } from '../seo/structured-data';
import type { CatalogErrorKey } from './catalog-error';
import { getConfig } from '../config';
import { catalogErrorKey } from './catalog-error';
import { FiltersForm } from './catalog-forms';
import type { CatalogFilters, CatalogQuery, CatalogScope } from './catalog-params';
import {
  clearSheetParams,
  filterChips,
  firstPageParams,
  hasFilters,
  isPlainCatalog,
  parseCatalogParams,
  sheetFilterCount,
  sortParams,
  toFacetsQuery,
  toProductsQuery,
} from './catalog-params';
import { subcategories } from './category-tree';
import { FilterChips } from './filter-chips';
import { FilterSheet } from './filter-sheet';
import { getCategories, getCategoryDetail, getFacets, getProducts } from './load-catalog';
import { ProductGrid } from './product-grid';
import { SortMenu } from './sort-menu';
import { siteLocale } from '../i18n/site-locale';

type SearchParams = Record<string, string | string[] | undefined>;

interface CatalogPageProps {
  locale: Locale;
  /** Absent on `/catalog`, which lists every product. */
  categorySlug?: string;
  /** `/sale`: only what is on sale today (#752). */
  onSale?: boolean;
  searchParams: SearchParams;
}

/**
 * The page title (the search, else the category, else the catalog), the canonical address and
 * alternates (#338), and `noindex` for a searched, filtered, sorted or later page (decision 4).
 */
export async function catalogMetadata({
  locale,
  categorySlug,
  onSale = false,
  searchParams,
}: CatalogPageProps): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'Catalog' });
  const { filters } = parseCatalogParams(searchParams);
  const path = catalogPath(categorySlug, onSale);
  const categories = categorySlug === undefined ? null : await getCategories(locale, categorySlug);
  const category = categories?.ok
    ? categories.data.find((c) => c.slug === categorySlug)
    : undefined;
  const seo = await publicPageMetadata(path, siteLocale(locale), {
    // An empty sale page is of no use to anybody who searches.
    indexable: isPlainCatalog(filters) && (!onSale || (await hasSales())),
    languages: category?.languages,
  });
  if (filters.q !== undefined) return { title: t('searchTitle', { q: filters.q }), ...seo };
  if (categorySlug !== undefined) {
    if (category !== undefined) {
      const detail = isPlainCatalog(filters)
        ? await getCategoryDetail(categorySlug, siteLocale(locale))
        : null;
      const text = detail?.description ?? null;
      // The photo the home page shows for it: its own, else its newest product's.
      const shown = await getPublicCategories(siteLocale(locale));
      const photo = shown.ok && shown.data.find((c) => c.slug === categorySlug)?.imageUrl;
      return {
        title: detail?.seoTitle ?? category.name,
        description:
          detail?.seoDescription ??
          (text === null ? undefined : searchDescriptionFrom(plainRichText(text))),
        ...seo,
        ...(photo && {
          openGraph: await sharedLink(siteLocale(locale), { url: photo, alt: category.name }),
        }),
      };
    }
  }
  return onSale
    ? { title: t('saleTitle'), description: t('saleDescription'), ...seo }
    : { title: t('title'), ...seo };
}

function catalogPath(categorySlug: string | undefined, onSale: boolean): `/${string}` {
  if (onSale) return '/sale';
  return categorySlug === undefined ? '/catalog' : `/catalog/${categorySlug}`;
}

/** `/catalog`, `/catalog/[categorySlug]` and `/sale`: the pages only pass their route values here. */
export async function CatalogPage({
  locale,
  categorySlug,
  onSale = false,
  searchParams,
}: CatalogPageProps) {
  const t = await getTranslations({ locale, namespace: 'Catalog' });
  const tHeader = await getTranslations({ locale, namespace: 'Header' });
  const { filters, invalid } = parseCatalogParams(searchParams);
  const scope = { category: categorySlug, onSale };
  const [categories, products, counts] = await Promise.all([
    getCategories(locale, categorySlug),
    getProducts(toProductsQuery(filters, locale, scope)),
    getFacets(toFacetsQuery(filters, locale, scope)),
  ]);
  // Without the counts the detail filters are left out; price and stock still work.
  const facets = counts.ok ? counts.data : null;
  // The category layout already answers 404 for an unknown slug; this catches one deleted since.
  if (!products.ok && products.error.status === 404) notFound();

  const path = catalogPath(categorySlug, onSale);
  const title = t(onSale ? 'saleTitle' : 'title');
  const action = getPathname({ href: path, locale });
  const category = categories.ok ? categories.data.find((c) => c.slug === categorySlug) : undefined;
  // Its text is about the whole category, so only the plain page has it (#630).
  const detail =
    category !== undefined && isPlainCatalog(filters)
      ? await getCategoryDetail(category.slug, siteLocale(locale))
      : null;
  const heading =
    filters.q === undefined ? (category?.name ?? title) : t('searchTitle', { q: filters.q });

  // Sorting by relevance needs a search query; the default is relevance with one, newest without.
  const sorts = STORE_PRODUCT_SORTS.filter(
    (sort) => sort !== 'relevance' || filters.q !== undefined,
  );
  const sort = filters.sort ?? (filters.q === undefined ? 'newest' : 'relevance');
  const sortOptions = sorts.map((value) => ({ sort: value, query: sortParams(filters, value) }));

  // The route to this listing, the listing itself last: its own crumb is the heading below.
  const categoryCrumbs =
    category !== undefined && categories.ok
      ? categoryTrail(categories.data, category.slug).map((c) => ({
          name: c.name,
          path: `/catalog/${c.slug}` as const,
        }))
      : [{ name: title, path }];
  const searching = filters.q !== undefined;
  const children =
    categorySlug !== undefined && categories.ok ? subcategories(categories.data, categorySlug) : [];
  const trail = searching ? [...categoryCrumbs, { name: heading, path }] : categoryCrumbs;

  return (
    <div className="flex flex-col gap-5">
      {/*
        The heading as the route's last step, the way most shops head a listing (owner, #381):
        "Головна › Тканини › Льон · 11 товарів", small, with the sort on the same line from
        1024 px, so the products start right below.
      */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
          <Breadcrumbs
            locale={siteLocale(locale)}
            trail={trail}
            parentsOnly
            structuredData={!searching}
          />
          <h1 className="font-sans text-base font-semibold">{heading}</h1>
          {products.ok && (
            <p className="text-muted-foreground">
              <span aria-hidden="true">· </span>
              <span>{t('total', { count: products.data.total })}</span>
            </p>
          )}
        </div>
        <div className="w-56 shrink-0 max-lg:hidden">
          <SortMenu path={path} current={sort} options={sortOptions} />
        </div>
      </div>
      {/* The menus show two levels, the API allows four: each page links to the next (#432, Q7). */}
      {children.length > 0 && (
        <nav aria-label={tHeader('categories')}>
          <ul className="flex flex-wrap gap-2">
            {children.map((child) => (
              <li key={child.id}>
                <Link
                  href={`/catalog/${child.slug}`}
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  {child.name}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {/* `group`: the results dim while changed filters load (`data-pending`, #381). */}
      <div className="group grid gap-x-10 gap-y-6 lg:grid-cols-[15rem_1fr]">
        {/* The categories are under "Каталог" in the header and in the phone menu (#381). */}
        <aside className="flex flex-col gap-8 max-lg:hidden">
          <div>
            <FiltersForm
              action={action}
              filters={filters}
              invalid={invalid}
              idPrefix="sidebar"
              facets={facets}
            />
          </div>
        </aside>
        <section
          aria-label={heading}
          className="flex min-w-0 flex-col gap-5 transition-opacity group-has-data-pending:opacity-50"
        >
          {/* From 1024 px only the chips are here: without them, no empty row above the products. */}
          <div
            className={cn('flex flex-col gap-3', filterChips(filters).length === 0 && 'lg:hidden')}
          >
            <div className="grid grid-cols-2 gap-2.5 lg:hidden">
              <div>
                {/* Keyed by the category: filters apply while it stays open; a category closes it. */}
                <FilterSheet key={categorySlug ?? ''} count={sheetFilterCount(filters)}>
                  <div className="flex flex-1 flex-col">
                    <FiltersForm
                      action={action}
                      filters={filters}
                      invalid={invalid}
                      idPrefix="sheet"
                      facets={facets}
                      sheet={{
                        resetHref: { pathname: path, query: clearSheetParams(filters) },
                        total: products.ok ? products.data.total : null,
                      }}
                    />
                  </div>
                </FilterSheet>
              </div>
              <SortMenu path={path} current={sort} options={sortOptions} />
            </div>
            <FilterChips path={path} filters={filters} />
          </div>
          {products.ok ? (
            <Results
              path={path}
              filters={filters}
              list={products.data}
              locale={locale}
              scope={scope}
            />
          ) : (
            <LoadError
              errorKey={catalogErrorKey(products.error)}
              firstPage={{ pathname: path, query: firstPageParams(filters) }}
            />
          )}
          {typeof detail?.description === 'string' && (
            <div className="mt-6">
              <ExpandableText>
                <div lang={detail.descriptionLanguage ?? undefined}>
                  <RichText
                    text={detail.description}
                    heading={2}
                    imagesUrl={getConfig().ASSETS_BASE_URL}
                  />
                </div>
              </ExpandableText>
            </div>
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
  firstPage: { pathname: string; query: CatalogQuery };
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
  locale,
  scope,
}: {
  path: string;
  filters: CatalogFilters;
  list: StoreProductList;
  locale: Locale;
  scope: CatalogScope;
}) {
  const t = await getTranslations('Catalog');
  if (list.items.length === 0) {
    const noSales = scope.onSale === true && !hasFilters(filters);
    return (
      <div className="flex flex-col items-start gap-3">
        <h2 className="text-xl font-semibold">{noSales ? t('noSales.title') : t('empty.title')}</h2>
        <p className="text-muted-foreground">
          {noSales ? t('noSales.description') : t('empty.description')}
        </p>
        {noSales && (
          <Link href="/catalog" className={buttonVariants({ variant: 'outline' })}>
            {t('allProducts')}
          </Link>
        )}
        {hasFilters(filters) && (
          <Link href={path} className={buttonVariants({ variant: 'outline' })}>
            {t('filters.clear')}
          </Link>
        )}
      </div>
    );
  }
  const firstPage = firstPageParams(filters);
  return (
    <div className="flex flex-col gap-6">
      {/* Keyed by the listing, so another filter or sort starts again from what the server sent. */}
      <ProductGrid
        key={JSON.stringify([scope, filters])}
        initial={list}
        path={path}
        query={{
          url: firstPage,
          api: {
            ...firstPage,
            locale,
            ...(scope.category !== undefined && { category: scope.category }),
            ...(scope.onSale === true && { onSale: 'true' }),
          },
        }}
      />
      {filters.cursor !== undefined && (
        // A later page reached without JavaScript (the button's link): the way back to the start.
        <Link
          href={{ pathname: path, query: firstPage }}
          className="self-center text-sm underline underline-offset-4"
        >
          {t('pagination.first')}
        </Link>
      )}
    </div>
  );
}
