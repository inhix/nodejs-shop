import type { Metadata } from 'next';
import { getLocale } from 'next-intl/server';

import { CatalogPage, catalogMetadata } from '../../../../catalog/catalog-page';

// In a route group so that its `loading.tsx` does not wrap `[categorySlug]`, whose layout must
// answer 404 before the response starts streaming.

export async function generateMetadata({
  searchParams,
}: PageProps<'/[locale]/catalog'>): Promise<Metadata> {
  return catalogMetadata({ locale: await getLocale(), searchParams: await searchParams });
}

export default async function AllProductsPage({ searchParams }: PageProps<'/[locale]/catalog'>) {
  return <CatalogPage locale={await getLocale()} searchParams={await searchParams} />;
}
