import type { Locale } from '@shop/contracts';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { ProductCard } from '../../catalog/product-card';
import { CategoryIndex } from '../../home/category-index';
import { HomeHero } from '../../home/home-hero';
import { PrintSoon } from '../../home/print-soon';
import { Link } from '../../i18n/navigation';
import { sellerDetails } from '../../legal/seller';
import { getNewestProducts, getPublicCategories } from '../../seo/public-catalog';
import { JsonLd } from '../../seo/json-ld';
import { publicPageMetadata } from '../../seo/site-metadata';
import { organizationData } from '../../seo/structured-data';

// Rendered per request from the API's cached answers (5 minutes): the build has no API.
export const dynamic = 'force-dynamic';

/** The hero's newest products and the "Більше тканин" grid after them (#346 decision 6). */
const HERO_NEWEST = 6;
const MORE = 8;

export async function generateMetadata({ params }: PageProps<'/[locale]'>): Promise<Metadata> {
  const locale: Locale = (await params).locale === 'en' ? 'en' : 'uk';
  const t = await getTranslations({ locale, namespace: 'Home' });
  return { description: t('description'), ...publicPageMetadata('/', locale) };
}

/**
 * The home page in design E1 (#353): the hero with the newest products, the categories, more
 * products (the next newest, until there is sales data for "Популярні") and printing, which is
 * coming. One request gives both product lists.
 */
export default async function HomePage({ params }: PageProps<'/[locale]'>) {
  const locale: Locale = (await params).locale === 'en' ? 'en' : 'uk';
  const t = await getTranslations({ locale, namespace: 'Home' });
  const tShop = await getTranslations({ locale, namespace: 'Shop' });
  const [categories, newest] = await Promise.all([
    getPublicCategories(locale),
    getNewestProducts(locale, HERO_NEWEST + MORE),
  ]);
  const topLevel = categories.ok
    ? categories.data
        .filter((category) => category.parentId === null)
        .sort((a, b) => a.sortOrder - b.sortOrder)
    : [];
  const products = newest.ok ? newest.data.items : [];
  const more = products.slice(HERO_NEWEST);
  return (
    <div className="flex flex-col gap-14 max-md:gap-10">
      <JsonLd data={organizationData(sellerDetails(), tShop('name'))} />
      <HomeHero newest={products.slice(0, HERO_NEWEST)} />
      {topLevel.length > 0 && (
        <section aria-labelledby="home-categories" className="flex flex-col gap-4">
          <h2 id="home-categories" className="text-[1.75rem] font-semibold max-md:text-[1.375rem]">
            {t('categories')}
          </h2>
          <CategoryIndex categories={topLevel} />
        </section>
      )}
      {more.length > 0 && (
        <section aria-labelledby="home-more" className="flex flex-col gap-4">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="home-more" className="text-[1.75rem] font-semibold max-md:text-[1.375rem]">
              {t('more')}
            </h2>
            <Link href="/catalog" className="text-sm font-semibold underline underline-offset-4">
              {t('allCatalog')}
            </Link>
          </div>
          {/* Three columns show six; four (from 1280 px) and two (phones) show all eight. */}
          <ul className="grid grid-cols-2 gap-4 max-md:gap-2.5 md:grid-cols-3 md:max-xl:[&>li:nth-child(n+7)]:hidden xl:grid-cols-4">
            {more.map((product) => (
              <li key={product.id}>
                <ProductCard product={product} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <PrintSoon />
    </div>
  );
}
