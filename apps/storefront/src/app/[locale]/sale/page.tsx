import type { Metadata } from 'next';
import { getLocale } from 'next-intl/server';

import { CatalogPage, catalogMetadata } from '../../../catalog/catalog-page';

/** «Знижки» (#752): the catalog with only what is on sale now. */
export async function generateMetadata({
  searchParams,
}: PageProps<'/[locale]/sale'>): Promise<Metadata> {
  return catalogMetadata({
    locale: await getLocale(),
    onSale: true,
    searchParams: await searchParams,
  });
}

export default async function SalePage({ searchParams }: PageProps<'/[locale]/sale'>) {
  return <CatalogPage locale={await getLocale()} onSale searchParams={await searchParams} />;
}
