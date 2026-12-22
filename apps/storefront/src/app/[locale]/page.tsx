import type { Locale } from '@shop/contracts';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { ProductCard } from '../../catalog/product-card';
import { Link } from '../../i18n/navigation';
import { getNewestProducts, getPublicCategories } from '../../seo/public-catalog';
import { sellerDetails } from '../../legal/seller';
import { JsonLd } from '../../seo/json-ld';
import { publicPageMetadata } from '../../seo/site-metadata';
import { organizationData } from '../../seo/structured-data';

// Rendered per request from the API's cached answers (5 minutes): the build has no API.
export const dynamic = 'force-dynamic';

/** How many new products the home page shows (#338, decision 1). */
const NEWEST = 8;

export async function generateMetadata({ params }: PageProps<'/[locale]'>): Promise<Metadata> {
  const locale: Locale = (await params).locale === 'en' ? 'en' : 'uk';
  const t = await getTranslations({ locale, namespace: 'Home' });
  return { description: t('description'), ...publicPageMetadata('/', locale) };
}

/**
 * The home page (#338, decision 1): a line about the shop, the top-level categories, the
 * newest products and how delivery, payment and returns work. Plain until the design pass.
 */
export default async function HomePage({ params }: PageProps<'/[locale]'>) {
  const locale: Locale = (await params).locale === 'en' ? 'en' : 'uk';
  const t = await getTranslations({ locale, namespace: 'Home' });
  const tShop = await getTranslations({ locale, namespace: 'Shop' });
  const [categories, newest] = await Promise.all([
    getPublicCategories(locale),
    getNewestProducts(locale, NEWEST),
  ]);
  const topLevel = categories.ok
    ? categories.data
        .filter((category) => category.parentId === null)
        .sort((a, b) => a.sortOrder - b.sortOrder)
    : [];
  const seller = sellerDetails();
  return (
    <div className="flex flex-col gap-10">
      <JsonLd data={organizationData(seller, tShop('name'))} />
      <section className="flex max-w-2xl flex-col gap-2">
        <h1 className="text-3xl font-semibold">{tShop('name')}</h1>
        <p className="text-lg text-muted-foreground">{t('intro')}</p>
      </section>
      {topLevel.length > 0 && (
        <section aria-labelledby="home-categories" className="flex flex-col gap-3">
          <h2 id="home-categories" className="text-xl font-semibold">
            {t('categories')}
          </h2>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {topLevel.map((category) => (
              <li key={category.id}>
                <Link
                  href={`/catalog/${category.slug}`}
                  className="flex h-20 items-center justify-center rounded-md border p-3 text-center font-medium hover:bg-muted"
                >
                  {category.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {newest.ok && newest.data.items.length > 0 && (
        <section aria-labelledby="home-newest" className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="home-newest" className="text-xl font-semibold">
              {t('newest')}
            </h2>
            <Link
              href={{ pathname: '/catalog', query: { sort: 'newest' } }}
              className="text-sm font-medium underline underline-offset-4"
            >
              {t('allNewest')}
            </Link>
          </div>
          <ul className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
            {newest.data.items.map((product) => (
              <li key={product.id}>
                <ProductCard product={product} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label={t('factsLabel')}>
        <ul className="grid gap-4 sm:grid-cols-3">
          {(
            [
              ['delivery', '/delivery-payment'],
              ['payment', '/delivery-payment'],
              ['returns', '/returns'],
            ] as const
          ).map(([fact, href]) => (
            <li key={fact} className="flex flex-col gap-1 rounded-md border p-4">
              <Link href={href} className="font-medium underline-offset-4 hover:underline">
                {t(`facts.${fact}.title`)}
              </Link>
              <span className="text-sm text-muted-foreground">{t(`facts.${fact}.text`)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
