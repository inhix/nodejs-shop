import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { requireStaff } from '../../../../staff/current-staff';
import { printProblemOf } from '../../../../waybills/print-problem';
import { waybillsHref } from '../../../../waybills/waybills-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('PrintWaybills');
  return { title: t('notPrinted') };
}

/** Opened instead of the PDF when there is none (#440). */
export default async function NotPrintedPage({ searchParams }: PageProps<'/waybills/not-printed'>) {
  await requireStaff();
  const t = await getTranslations('PrintWaybills');
  const problem = printProblemOf((await searchParams).problem);
  return (
    <div className="flex flex-col items-start gap-6">
      <h1 className="text-2xl font-semibold">{t('notPrinted')}</h1>
      <Alert variant="destructive">
        <AlertDescription>{t(`problems.${problem}`)}</AlertDescription>
      </Alert>
      <Link href={waybillsHref({ view: 'ready' })} className="underline underline-offset-4">
        {t('toReady')}
      </Link>
    </div>
  );
}
