import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { DiscountForm } from '../../../../discounts/discount-form';
import { requireStaff } from '../../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('DiscountForm');
  return { title: t('newTitle') };
}

/** A new discount code (#487). */
export default async function NewDiscountPage() {
  await requireStaff();
  const t = await getTranslations('DiscountForm');
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col items-start gap-2">
        <Link href="/discounts" className="text-sm underline underline-offset-4">
          {t('back')}
        </Link>
        <h1 className="text-2xl font-semibold">{t('newTitle')}</h1>
      </div>
      <DiscountForm />
    </div>
  );
}
