import { getLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { getCategories } from '../../../../catalog/load-catalog';

/**
 * Answers an unknown category with a real 404. The check runs here, outside the page's
 * `loading.tsx`: once the loading state streams, the status is already 200. When the categories
 * cannot be loaded, the page renders and shows the error.
 */
export default async function CategoryLayout({
  children,
  params,
}: LayoutProps<'/[locale]/catalog/[categorySlug]'>) {
  const { categorySlug } = await params;
  const categories = await getCategories(await getLocale(), categorySlug);
  if (categories.ok && !categories.data.some((category) => category.slug === categorySlug)) {
    notFound();
  }
  return children;
}
