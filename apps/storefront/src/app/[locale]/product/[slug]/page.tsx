import type { Metadata } from 'next';
import { hasLocale } from 'next-intl';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { routing } from '../../../../i18n/routing';
import { Breadcrumbs } from '../../../../seo/breadcrumbs';
import { getPublicCategories } from '../../../../seo/public-catalog';
import { publicPageMetadata } from '../../../../seo/site-metadata';
import { categoryTrail } from '../../../../seo/structured-data';
import { getProduct } from '../../../../product/get-product';
import { ProductGallery, SelectedVariantGallery } from '../../../../product/product-gallery';
import { productJsonLd, serializeJsonLd } from '../../../../product/product-json-ld';
import { ProductSpecs } from '../../../../fabric/product-specs';
import { PurchasePanel } from '../../../../product/purchase-panel';
import { SelectedVariantPanel } from '../../../../product/selected-variant-panel';

/**
 * Generated on first request and regenerated at most every five minutes (ISR, ADR 0008
 * Amendments). Must equal `PUBLIC_REVALIDATE_SECONDS`: Next.js reads this export as a literal.
 */
export const revalidate = 300;

/** No product is rendered at build time: the build has no API. Each renders on first visit. */
export function generateStaticParams() {
  return [];
}

/** At most this many characters of the description go into the meta description. */
const META_DESCRIPTION_LENGTH = 160;

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/product/[slug]'>): Promise<Metadata> {
  const { locale, slug } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const product = await getProduct(slug, locale);
  if (product === null) return {};
  const description =
    product.description === null
      ? undefined
      : Array.from(product.description).slice(0, META_DESCRIPTION_LENGTH).join('');
  const image = product.images[0];
  return {
    title: product.name,
    description,
    ...publicPageMetadata(`/product/${product.slug}`, locale),
    openGraph: {
      type: 'website',
      title: product.name,
      description,
      ...(image === undefined
        ? {}
        : { images: [{ url: image.url, alt: image.alt ?? product.name }] }),
    },
  };
}

export default async function ProductPage({ params }: PageProps<'/[locale]/product/[slug]'>) {
  const { locale, slug } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const product = await getProduct(slug, locale);
  if (product === null) notFound();

  const categories = await getPublicCategories(locale);
  const trail = categories.ok ? categoryTrail(categories.data, product.category.slug) : [];
  const panel = { productPath: `/product/${product.slug}`, variants: product.variants, locale };
  const gallery = { images: product.images, variants: product.variants, productName: product.name };
  return (
    <div className="flex flex-col gap-6">
      <Breadcrumbs
        locale={locale}
        trail={[
          ...trail.map((c) => ({ name: c.name, path: `/catalog/${c.slug}` as const })),
          { name: product.name, path: `/product/${product.slug}` },
        ]}
      />
      <article className="grid gap-10 md:grid-cols-2 lg:gap-14">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(productJsonLd(product)) }}
        />
        <Suspense fallback={<ProductGallery {...gallery} requestedVariantId={null} />}>
          <SelectedVariantGallery {...gallery} />
        </Suspense>
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-4">
            <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
              {product.name}
            </h1>
            {product.description !== null && (
              <p className="whitespace-pre-line text-muted-foreground">{product.description}</p>
            )}
          </div>
          <Suspense fallback={<PurchasePanel {...panel} requestedVariantId={null} />}>
            <SelectedVariantPanel {...panel} />
          </Suspense>
          <ProductSpecs details={product.details} />
        </div>
      </article>
    </div>
  );
}
