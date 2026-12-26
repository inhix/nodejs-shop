import { getLocale } from 'next-intl/server';
import { headers } from 'next/headers';
import { notFound, permanentRedirect } from 'next/navigation';

import { currentCategorySlug, getCategories } from '../../../../catalog/load-catalog';
import { getPathname } from '../../../../i18n/navigation';
import { pageQuery } from '../../../../page-query';

/**
 * Answers an unknown category with a real 404, and a former address of one with a permanent
 * redirect to the current one (#626). The check runs here, outside the page's
 * `loading.tsx`: once the loading state streams, the status is already 200. When the categories
 * cannot be loaded, the page renders and shows the error.
 */
export default async function CategoryLayout({
  children,
  params,
}: LayoutProps<'/[locale]/catalog/[categorySlug]'>) {
  const { categorySlug } = await params;
  const locale = await getLocale();
  const categories = await getCategories(locale, categorySlug);
  if (categories.ok && !categories.data.some((category) => category.slug === categorySlug)) {
    const current = await currentCategorySlug(categorySlug, locale);
    if (current === null || current === categorySlug) notFound();
    const path = getPathname({ href: `/catalog/${current}`, locale });
    permanentRedirect(`${path}${pageQuery(await headers())}`);
  }
  return children;
}
