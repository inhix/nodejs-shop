import { adminOrderListSchema, WAYBILL_FILTERS } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { requireStaff } from '../../../staff/current-staff';
import { ListTabs } from '../../../staff/list-tabs';
import { lastPrintFormat } from '../../../waybills/print-format';
import { WaybillResults } from '../../../waybills/waybill-results';
import { PAGE_SIZE, parseWaybillsView, waybillsHref } from '../../../waybills/waybills-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Waybills');
  return { title: t('title') };
}

/** Orders by where their waybill stands (#438): those still without one first. */
export default async function WaybillsPage({ searchParams }: PageProps<'/waybills'>) {
  await requireStaff();
  const t = await getTranslations('Waybills');
  const view = parseWaybillsView(await searchParams);
  const client = await getApiClient();
  const loaded = await load(adminOrderListSchema, () =>
    client.GET('/admin/orders', {
      params: {
        query: {
          waybill: view.view,
          limit: PAGE_SIZE,
          ...(view.cursor !== undefined && { cursor: view.cursor }),
        },
      },
    }),
  );
  // The view is checked above, so a 400 is a page marker the API cannot read.
  if (!loaded.ok && loaded.error.status === 400 && view.cursor !== undefined) {
    redirect(waybillsHref({ view: view.view }));
  }
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <ListTabs
        label={t('viewsLabel')}
        tabs={WAYBILL_FILTERS.map((name) => ({
          href: waybillsHref({ view: name }),
          text: t(`views.${name}`),
          current: name === view.view,
        }))}
      />
      <WaybillResults view={view} loaded={loaded} printFormat={await lastPrintFormat()} />
    </div>
  );
}
