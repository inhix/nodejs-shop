import { idParamsSchema } from '@shop/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { requireStaff } from '../../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Orders');
  return { title: t('orderTitle') };
}

/** Where the list's links go until the order page is built (6b-3, #323). */
export default async function OrderPage({ params }: PageProps<'/orders/[id]'>) {
  await requireStaff();
  if (!idParamsSchema.safeParse(await params).success) notFound();
  const t = await getTranslations('Orders');
  return (
    <div className="flex max-w-xl flex-col gap-2">
      <h1 className="text-2xl font-semibold">{t('orderTitle')}</h1>
      <p className="text-muted-foreground">{t('orderSoon')}</p>
      <Link href="/orders" className="text-primary underline-offset-4 hover:underline">
        {t('backToList')}
      </Link>
    </div>
  );
}
