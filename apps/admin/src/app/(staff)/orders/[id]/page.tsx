import { adminOrderSchema, idParamsSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { cache } from 'react';

import { getApiClient } from '../../../../api-client';
import { listOf } from '../../../../orders/list-query';
import { OrderDetails } from '../../../../orders/order-details';
import { requireStaff } from '../../../../staff/current-staff';
import { lastPrintFormat } from '../../../../waybills/print-format';

/** Asked once per request: the page and its title both need it. */
const loadOrder = cache(async (id: string) => {
  const client = await getApiClient();
  return load(adminOrderSchema, () =>
    client.GET('/admin/orders/{id}', { params: { path: { id } } }),
  );
});

export async function generateMetadata({ params }: PageProps<'/orders/[id]'>): Promise<Metadata> {
  const t = await getTranslations('Order');
  const id = idParamsSchema.safeParse(await params);
  const loaded = id.success ? await loadOrder(id.data.id) : undefined;
  return {
    title: loaded?.ok ? t('title', { number: String(loaded.data.number) }) : t('untitled'),
  };
}

/** One order (#421) and staff's actions on it (#428). */
export default async function OrderPage({ params, searchParams }: PageProps<'/orders/[id]'>) {
  const staff = await requireStaff();
  const id = idParamsSchema.safeParse(await params);
  if (!id.success) notFound();
  const loaded = await loadOrder(id.data.id);
  if (loaded.ok) {
    return (
      <OrderDetails
        order={loaded.data}
        backTo={listOf(await searchParams)}
        printFormat={await lastPrintFormat()}
        staffId={staff?.id ?? null}
      />
    );
  }
  if (loaded.error.status === 404) notFound();
  const t = await getTranslations('Order');
  return (
    <Alert variant="destructive">
      <AlertDescription>{t('unavailable')}</AlertDescription>
    </Alert>
  );
}
