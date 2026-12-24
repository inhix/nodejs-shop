import { idParamsSchema } from '@shop/contracts';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DiscountDelete } from '../../../../discounts/discount-delete';
import { DiscountForm } from '../../../../discounts/discount-form';
import { DiscountSummary } from '../../../../discounts/discount-summary';
import { loadDiscount } from '../../../../discounts/load-discount';
import { requireStaff } from '../../../../staff/current-staff';

export async function generateMetadata({
  params,
}: PageProps<'/discounts/[id]'>): Promise<Metadata> {
  const t = await getTranslations('Discounts');
  const id = idParamsSchema.safeParse(await params);
  const loaded = id.success ? await loadDiscount(id.data.id) : undefined;
  return { title: loaded?.ok ? loaded.data.code : t('title') };
}

/** One discount code: how it is doing, its rules, and deleting it (#487). */
export default async function DiscountPage({ params, searchParams }: PageProps<'/discounts/[id]'>) {
  await requireStaff();
  const id = idParamsSchema.safeParse(await params);
  if (!id.success) notFound();
  const loaded = await loadDiscount(id.data.id);
  if (!loaded.ok && loaded.error.status === 404) notFound();
  const t = await getTranslations('DiscountForm');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const code = loaded.data;
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col items-start gap-2">
        <Link href="/discounts" className="text-sm underline underline-offset-4">
          {t('back')}
        </Link>
        <h1 className="text-2xl font-semibold break-all">{code.code}</h1>
        <DiscountSummary code={code} />
      </div>
      {(await searchParams).done === 'created' && (
        <Alert role="status">
          <AlertDescription>{t('created')}</AlertDescription>
        </Alert>
      )}
      <DiscountForm code={code} />
      <DiscountDelete code={code} />
    </div>
  );
}
