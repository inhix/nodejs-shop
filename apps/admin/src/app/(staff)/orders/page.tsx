import { adminOrderListSchema, attentionListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { allDone } from '../../../attention/all-done';
import { ordersHref, parseOrdersView, toApiQuery } from '../../../orders/list-query';
import { OrderFilters } from '../../../orders/order-filters';
import { OrderResults } from '../../../orders/order-results';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Orders');
  return { title: t('title') };
}

/** Staff's orders (#418): those waiting for staff first, or all; the address holds the filters. */
export default async function OrdersPage({ searchParams }: PageProps<'/orders'>) {
  await requireStaff();
  const t = await getTranslations('Orders');
  const view = parseOrdersView(await searchParams);
  const client = await getApiClient();
  const loaded = await load(adminOrderListSchema, () =>
    client.GET('/admin/orders', { params: { query: toApiQuery(view) } }),
  );
  // Everything else in the query is checked above, so a 400 is a page marker the API cannot read.
  const { cursor, ...firstPage } = view;
  if (!loaded.ok && loaded.error.status === 400 && cursor !== undefined) {
    redirect(ordersHref(firstPage));
  }
  const done = await allDone(view, loaded, () =>
    load(attentionListSchema, () =>
      client.GET('/admin/attention', { params: { query: { limit: 1 } } }),
    ),
  );
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <OrderFilters view={view} />
      <OrderResults view={view} loaded={loaded} allDone={done} />
    </div>
  );
}
