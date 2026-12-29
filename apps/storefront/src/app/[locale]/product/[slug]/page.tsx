import type { Metadata } from 'next';
import { searchDescriptionFrom } from '@shop/contracts';
import { cn } from '@shop/ui';
import { plainRichText, RichText } from '@shop/ui/rich-text';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { analyticsOn } from '../../../../analytics/umami';
import { StepCounter } from '../../../../analytics/visit-counter';
import { Suspense } from 'react';

import { getConfig } from '../../../../config';
import { getContactLinks } from '../../../../contact/contact-links';
import { QuestionsLine } from '../../../../contact/questions-line';
import { routing } from '../../../../i18n/routing';
import { Breadcrumbs } from '../../../../seo/breadcrumbs';
import { getCachedPageCategories, getSimilarProducts } from '../../../../seo/public-catalog';
import { publicPageMetadata, sharedLink } from '../../../../seo/site-metadata';
import { categoryTrail } from '../../../../seo/structured-data';
import { getProduct } from '../../../../product/get-product';
import { ProductGallery, SelectedVariantGallery } from '../../../../product/product-gallery';
import { productJsonLd, serializeJsonLd } from '../../../../product/product-json-ld';
import { nameLanguage } from '../../../../catalog/name-language';
import { ProductCard } from '../../../../catalog/product-card';
import { keyFacts, MAX_SIDE_SPECS, specRowCount } from '../../../../fabric/fabric-text';
import { ProductSpecs } from '../../../../fabric/product-specs';
import { ExpandableText } from '../../../../product/expandable-text';
import { PurchasePanel } from '../../../../product/purchase-panel';
import { SelectedVariantPanel } from '../../../../product/selected-variant-panel';

/**
 * Generated on first request and again when it is over five minutes old (ISR, ADR 0008
 * Amendments). Must equal `PUBLIC_REVALIDATE_SECONDS`: Next.js reads this export as a literal.
 */
export const revalidate = 300;

/** No product is rendered at build time: the build has no API. Each renders on first visit. */
export function generateStaticParams() {
  return [];
}

/** "Схожі тканини": this many other products of the category (#383). */
const SIMILAR_COUNT = 4;

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/product/[slug]'>): Promise<Metadata> {
  const { locale, slug } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const product = await getProduct(slug, locale);
  if (product === null) return {};
  // What staff wrote for search engines, else the product's own texts (#630).
  const title = product.seoTitle ?? product.name;
  const description =
    product.seoDescription ??
    (product.description === null
      ? undefined
      : searchDescriptionFrom(plainRichText(product.description)));
  const image = product.images[0];
  return {
    title,
    description,
    ...(await publicPageMetadata(`/product/${product.slug}`, locale, {
      languages: product.languages,
    })),
    openGraph: {
      ...(await sharedLink(locale, image && { url: image.url, alt: image.alt ?? product.name })),
      title,
      description,
    },
  };
}

export default async function ProductPage({ params }: PageProps<'/[locale]/product/[slug]'>) {
  const { locale, slug } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const product = await getProduct(slug, locale);
  if (product === null) notFound();

  const [categories, similar, contactLinks, t, tFabric] = await Promise.all([
    getCachedPageCategories(locale),
    getSimilarProducts(locale, product.category.slug, product.id, SIMILAR_COUNT),
    getContactLinks(),
    getTranslations({ locale, namespace: 'Product' }),
    getTranslations({ locale, namespace: 'Fabric' }),
  ]);
  const trail = categories.ok ? categoryTrail(categories.data, product.category.slug) : [];
  const panel = {
    productPath: `/product/${product.slug}`,
    variants: product.variants,
    locale,
    samplePrice: product.samplePrice,
    productName: product.name,
  };
  const gallery = { images: product.images, variants: product.variants, productName: product.name };
  const facts = keyFacts(product.details, {
    fibre: (fibre) => tFabric(`fibre.${fibre}`),
    width: (width) => tFabric('widthValue', { width }),
    density: (density) => tFabric('densityValue', { density }),
  });
  // Owner, #383: a short list of specs sits beside the gallery under the purchase area from
  // 1024 px; a long one, and any list below 1024 px, goes under both columns.
  const sideSpecs = specRowCount(product.details) <= MAX_SIDE_SPECS;
  const fabric = product.variants.some((variant) => variant.measure === 'length');
  return (
    <div className="flex flex-col gap-6">
      {analyticsOn() && <StepCounter step="product" of={product.id} />}
      {/* The route to the product; its name is the heading beside the gallery (#383). */}
      <Breadcrumbs
        locale={locale}
        parentsOnly
        trail={[
          ...trail.map((c) => ({ name: c.name, path: `/catalog/${c.slug}` as const })),
          { name: product.name, path: `/product/${product.slug}` },
        ]}
      />
      <article className="grid items-start gap-x-12 gap-y-10 md:grid-cols-2 lg:grid-cols-[7fr_5fr]">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(productJsonLd(product)) }}
        />
        {/*
          The gallery stays in view while the purchase area and short specs scroll, on desktop
          only: there nothing else is in its column. Where the specs span both columns (a long
          list, or below 1024 px) it scrolls away, or it would slide over them.
        */}
        <div
          className={cn(
            sideSpecs &&
              'lg:sticky lg:top-[calc(var(--header-height,4.5rem)+1.5rem)] lg:row-span-2',
          )}
        >
          <Suspense fallback={<ProductGallery {...gallery} requestedVariantId={null} />}>
            <SelectedVariantGallery {...gallery} />
          </Suspense>
        </div>
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <h1
              lang={nameLanguage(product, locale)}
              className="text-[2.25rem] leading-tight font-semibold max-md:text-[1.75rem]"
            >
              {product.name}
            </h1>
            {facts !== null && (
              <p className="font-mono text-[0.8125rem] text-muted-foreground">{facts}</p>
            )}
          </div>
          <Suspense fallback={<PurchasePanel {...panel} requestedVariantId={null} />}>
            <SelectedVariantPanel {...panel} />
          </Suspense>
          <QuestionsLine links={contactLinks} about={{ product: product.name }} />
        </div>
        <div className={cn('md:col-span-2', sideSpecs && 'lg:col-span-1 lg:col-start-2')}>
          <ProductSpecs details={product.details} />
        </div>
      </article>
      {product.description !== null && (
        <section aria-labelledby="product-description" className="flex flex-col gap-3">
          <h2 id="product-description" className="text-2xl font-semibold">
            {t('description.title')}
          </h2>
          <ExpandableText>
            <div lang={product.descriptionLanguage ?? undefined}>
              <RichText
                text={product.description}
                heading={3}
                imagesUrl={getConfig().ASSETS_BASE_URL}
              />
            </div>
          </ExpandableText>
        </section>
      )}
      {similar.length > 0 && (
        <section aria-labelledby="similar-products" className="mt-4 flex flex-col gap-4">
          <h2 id="similar-products" className="text-2xl font-semibold">
            {fabric ? t('similarFabrics') : t('similarProducts')}
          </h2>
          <ul className="grid grid-cols-2 gap-4 max-md:gap-2.5 md:grid-cols-3 lg:grid-cols-4">
            {similar.map((item, index) => (
              // Three on a tablet's row, so the fourth waits for the desktop.
              <li key={item.id} className={cn(index === 3 && 'md:max-lg:hidden')}>
                <ProductCard product={item} heading="h3" />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
