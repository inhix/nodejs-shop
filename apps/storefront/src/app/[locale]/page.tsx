import type { Locale } from '@shop/contracts';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { ProductCard } from '../../catalog/product-card';
import { getConfig } from '../../config';
import { getContactLinks } from '../../contact/contact-links';
import { isMessenger } from '../../contact/networks';
import { CategoryIndex } from '../../home/category-index';
import { homeCategories } from '../../home/home-categories';
import { HERO_NEWEST, HOME_GRID, homeFabrics } from '../../home/home-fabrics';
import { HomeHero } from '../../home/home-hero';
import { homePage } from '../../home/home-text';
import { PrintSoon } from '../../home/print-soon';
import { Link } from '../../i18n/navigation';
import { sellerDetails } from '../../legal/seller';
import {
  getNewestProducts,
  getPopularFabrics,
  getPublicCategories,
} from '../../seo/public-catalog';
import { JsonLd } from '../../seo/json-ld';
import { publicPageMetadata } from '../../seo/site-metadata';
import { organizationData, websiteData } from '../../seo/structured-data';
import { shopPictures } from '../../shop-files/shop-files';
import { shopName } from '../../site/shop-name';
import { siteLocale } from '../../i18n/site-locale';

// Rendered per request from the API's cached answers (5 minutes): the build has no API.
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: PageProps<'/[locale]'>): Promise<Metadata> {
  const locale: Locale = siteLocale((await params).locale);
  const { text, languages } = await homePage(locale);
  return {
    description: text.description,
    ...(await publicPageMetadata('/', locale, languages && { languages })),
  };
}

/**
 * The home page in design E1 (#353): the hero with the newest products, the categories, the
 * popular fabrics (#408; the next newest products until enough fabric is sold) and printing,
 * which is coming.
 */
export default async function HomePage({ params }: PageProps<'/[locale]'>) {
  const locale: Locale = siteLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Home' });
  const name = await shopName(locale);
  const { STOREFRONT_URL: shopUrl } = getConfig();
  const { logo } = shopPictures();
  const [categories, newest, popular, contactLinks, { text, printing, language }, seller] =
    await Promise.all([
      getPublicCategories(locale),
      getNewestProducts(locale, HERO_NEWEST + HOME_GRID),
      getPopularFabrics(locale),
      getContactLinks(),
      homePage(locale),
      sellerDetails(locale),
    ]);
  const listed = categories.ok ? homeCategories(categories.data) : [];
  const textLang = language === locale ? undefined : language;
  const { hero, grid } = homeFabrics(newest.ok ? newest.data.items : [], popular);
  return (
    <div className="flex flex-col gap-14 max-md:gap-10">
      <JsonLd
        data={organizationData(
          seller,
          name,
          logo && `${shopUrl}${logo.path}`,
          contactLinks.filter((link) => !isMessenger(link)).map(({ url }) => url),
        )}
      />
      <JsonLd data={websiteData(name, shopUrl)} />
      <HomeHero newest={hero} text={text} lang={textLang} printing={printing} />
      {listed.length > 0 && (
        <section aria-labelledby="home-categories" className="flex flex-col gap-4">
          <h2 id="home-categories" className="text-[1.75rem] font-semibold max-md:text-[1.375rem]">
            {t('categories')}
          </h2>
          <CategoryIndex categories={listed} />
        </section>
      )}
      {grid.products.length > 0 && (
        <section aria-labelledby="home-fabrics" className="flex flex-col gap-4">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="home-fabrics" className="text-[1.75rem] font-semibold max-md:text-[1.375rem]">
              {t(grid.title)}
            </h2>
            <Link href="/catalog" className="text-sm font-semibold underline underline-offset-4">
              {t('allCatalog')}
            </Link>
          </div>
          {/* Three columns show six; four (from 1280 px) and two (phones) show all eight. */}
          <ul className="grid grid-cols-2 gap-4 max-md:gap-2.5 md:grid-cols-3 md:max-xl:[&>li:nth-child(n+7)]:hidden xl:grid-cols-4">
            {grid.products.map((product) => (
              <li key={product.id}>
                <ProductCard product={product} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {printing && <PrintSoon text={text.print} lang={textLang} />}
    </div>
  );
}
