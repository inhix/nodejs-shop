import type { Metadata } from 'next';
import { getLocale } from 'next-intl/server';

import { CatalogPage, catalogMetadata } from '../../../../catalog/catalog-page';

export async function generateMetadata({
  params,
  searchParams,
}: PageProps<'/[locale]/catalog/[categorySlug]'>): Promise<Metadata> {
  const { categorySlug } = await params;
  return catalogMetadata({
    locale: await getLocale(),
    categorySlug,
    searchParams: await searchParams,
  });
}

export default async function CategoryPage({
  params,
  searchParams,
}: PageProps<'/[locale]/catalog/[categorySlug]'>) {
  const { categorySlug } = await params;
  return (
    <CatalogPage
      locale={await getLocale()}
      categorySlug={categorySlug}
      searchParams={await searchParams}
    />
  );
}
