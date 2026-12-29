import { adminProductListSchema, LOCALES, storeLanguagesSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription, buttonVariants } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { categoryOptions } from '../../../categories/category-tree';
import { loadCategories } from '../../../categories/load-categories';
import { parseProductsView, productsHref, toApiQuery } from '../../../products/list-query';
import { ProductResults } from '../../../products/product-results';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Products');
  return { title: t('title') };
}

/** Every product, newest first (#454); the address holds the filters. */
export default async function ProductsPage({ searchParams }: PageProps<'/products'>) {
  await requireStaff();
  const t = await getTranslations('Products');
  const params = await searchParams;
  const view = parseProductsView(params);
  const client = await getApiClient();
  const [loaded, tree, shown] = await Promise.all([
    load(adminProductListSchema, () =>
      client.GET('/admin/products', { params: { query: toApiQuery(view) } }),
    ),
    loadCategories(),
    load(storeLanguagesSchema, () => client.GET('/store/languages')),
  ]);
  // Everything else in the query is checked above, so a 400 is a page marker the API cannot read.
  const { cursor, ...firstPage } = view;
  if (!loaded.ok && loaded.error.status === 400 && cursor !== undefined) {
    redirect(productsHref(firstPage));
  }
  // Without the categories the list still works, only without their names.
  const categories = tree.ok ? categoryOptions(tree.data.items) : [];
  const languages = shown.ok ? shown.data.languages : LOCALES;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <div className="mt-2 flex flex-wrap gap-2">
          <Link
            href={
              view.category === undefined
                ? '/products/new'
                : `/products/new?category=${view.category}`
            }
            className={buttonVariants({ className: 'h-10 px-4' })}
          >
            {t('add')}
          </Link>
          <Link
            href="/products/templates"
            className={buttonVariants({ variant: 'outline', className: 'h-10 px-4' })}
          >
            {t('templates')}
          </Link>
        </div>
      </div>
      {params.done === 'deleted' && (
        <Alert role="status">
          <AlertDescription>{t('deleted')}</AlertDescription>
        </Alert>
      )}
      <ProductResults view={view} loaded={loaded} categories={categories} languages={languages} />
    </div>
  );
}
