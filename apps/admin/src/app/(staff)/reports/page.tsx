import { REPORT_PERIODS, salesReportSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { analyticsPages, getConfig } from '../../../config';
import { parsePeriod, reportsHref } from '../../../reports/period';
import { SalesReport } from '../../../reports/sales-report';
import { requireStaff } from '../../../staff/current-staff';
import { ListTabs } from '../../../staff/list-tabs';
import { AdminsOnly } from '../../../staff/admins-only';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Reports');
  return { title: t('title') };
}

/** Sales over the last days (#494). For administrators; the API decides. */
export default async function ReportsPage({ searchParams }: PageProps<'/reports'>) {
  const user = await requireStaff();
  const t = await getTranslations('Reports');
  if (user?.role !== 'admin') return <AdminsOnly title={t('title')} />;
  const days = parsePeriod(await searchParams);
  const client = await getApiClient();
  const loaded = await load(salesReportSchema, () =>
    client.GET('/admin/reports/sales', { params: { query: { days } } }),
  );
  const visits = analyticsPages(getConfig());
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <ListTabs
        label={t('periods')}
        tabs={REPORT_PERIODS.map((period) => ({
          href: reportsHref(period),
          text: t('days', { count: Number(period) }),
          current: period === days,
        }))}
      />
      {loaded.ok ? (
        <SalesReport report={loaded.data} />
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
      {visits && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">{t('visits.title')}</h2>
          <p className="text-muted-foreground text-sm">{t('visits.about')}</p>
          <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <li>
              <a href={visits.visits} target="_blank" rel="noreferrer" className="underline">
                {t('visits.open')}
              </a>
            </li>
            <li>
              <a href={visits.steps} target="_blank" rel="noreferrer" className="underline">
                {t('visits.steps')}
              </a>
            </li>
          </ul>
        </section>
      )}
    </div>
  );
}
