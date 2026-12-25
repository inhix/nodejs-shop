import { idParamsSchema } from '@shop/contracts';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { loadAssistantStatus } from '../../../../assistant/load-status';
import { categoryOptions } from '../../../../categories/category-tree';
import { loadCategories } from '../../../../categories/load-categories';
import { loadProduct } from '../../../../products/load-product';
import { ProductDelete } from '../../../../products/product-delete';
import { ProductForm } from '../../../../products/product-form';
import { ProductFrame, ProductUnavailable } from '../../../../products/product-frame';
import { ProductPhotos } from '../../../../products/product-photos';
import { ProductVariants } from '../../../../products/product-variants';
import { requireStaff } from '../../../../staff/current-staff';

export async function generateMetadata({ params }: PageProps<'/products/[id]'>): Promise<Metadata> {
  const t = await getTranslations('Product');
  const id = idParamsSchema.safeParse(await params);
  const loaded = id.success ? await loadProduct(id.data.id) : undefined;
  return { title: loaded?.ok ? loaded.data.name.uk : t('untitled') };
}

/** One product: its texts, category and status (#455), its photos (#466), variants and stock (#465). */
export default async function ProductPage({ params, searchParams }: PageProps<'/products/[id]'>) {
  await requireStaff();
  const id = idParamsSchema.safeParse(await params);
  if (!id.success) notFound();
  const [loaded, tree, { available }] = await Promise.all([
    loadProduct(id.data.id),
    loadCategories(),
    loadAssistantStatus(),
  ]);
  if (!loaded.ok && loaded.error.status === 404) notFound();
  if (!loaded.ok || !tree.ok) return <ProductUnavailable />;
  const t = await getTranslations('ProductForm');
  const { done } = await searchParams;
  const product = loaded.data;
  return (
    <ProductFrame title={product.name.uk} status={product.status}>
      {done === 'created' && product.status === 'draft' && (
        <Alert role="status">
          <AlertDescription>{t('created')}</AlertDescription>
        </Alert>
      )}
      <ProductForm
        product={product}
        categories={categoryOptions(tree.data.items)}
        canSuggest={available}
      />
      <ProductPhotos product={product} />
      <ProductVariants product={product} />
      <ProductDelete product={product} />
    </ProductFrame>
  );
}
