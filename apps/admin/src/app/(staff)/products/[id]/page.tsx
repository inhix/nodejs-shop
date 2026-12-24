import { idParamsSchema } from '@shop/contracts';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { loadProduct } from '../../../../products/load-product';
import { ProductPhotos } from '../../../../products/product-photos';
import { ProductStatusBadge } from '../../../../products/product-status-badge';
import { ProductVariants } from '../../../../products/product-variants';
import { requireStaff } from '../../../../staff/current-staff';

export async function generateMetadata({ params }: PageProps<'/products/[id]'>): Promise<Metadata> {
  const t = await getTranslations('Product');
  const id = idParamsSchema.safeParse(await params);
  const loaded = id.success ? await loadProduct(id.data.id) : undefined;
  return { title: loaded?.ok ? loaded.data.name.uk : t('untitled') };
}

/** One product (#454): for now its variants and photos, to read. */
export default async function ProductPage({ params }: PageProps<'/products/[id]'>) {
  await requireStaff();
  const id = idParamsSchema.safeParse(await params);
  if (!id.success) notFound();
  const loaded = await loadProduct(id.data.id);
  if (!loaded.ok && loaded.error.status === 404) notFound();
  const t = await getTranslations('Product');
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <div className="flex flex-col items-start gap-2">
        <Link href="/products" className="text-sm underline underline-offset-4">
          {t('back')}
        </Link>
        {loaded.ok && (
          <>
            <h1 className="text-2xl font-semibold break-words">{loaded.data.name.uk}</h1>
            <ProductStatusBadge status={loaded.data.status} />
          </>
        )}
      </div>
      {loaded.ok ? (
        <>
          <ProductPhotos images={loaded.data.images} />
          <ProductVariants variants={loaded.data.variants} />
        </>
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
