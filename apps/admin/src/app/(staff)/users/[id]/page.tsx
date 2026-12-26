import { adminOrderListSchema, idParamsSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../../api-client';
import { requireStaff } from '../../../../staff/current-staff';
import { AdminsOnly } from '../../../../staff/admins-only';
import { usersHref } from '../../../../users/list-query';
import { loadUser } from '../../../../users/load-user';
import { UserAccount } from '../../../../users/user-account';
import { UserForms } from '../../../../users/user-forms';
import { LATEST_ORDERS, UserOrders } from '../../../../users/user-orders';

export async function generateMetadata({ params }: PageProps<'/users/[id]'>): Promise<Metadata> {
  const t = await getTranslations('Users');
  const id = idParamsSchema.safeParse(await params);
  const loaded = id.success ? await loadUser(id.data.id) : undefined;
  return { title: loaded?.ok ? `${loaded.data.lastName} ${loaded.data.firstName}` : t('title') };
}

/** One account: its state, latest orders and what an administrator can do with it (#482). */
export default async function UserPage({ params }: PageProps<'/users/[id]'>) {
  const staff = await requireStaff();
  if (staff?.role !== 'admin') {
    const t = await getTranslations('Users');
    return <AdminsOnly title={t('title')} />;
  }
  const id = idParamsSchema.safeParse(await params);
  if (!id.success) notFound();
  const client = await getApiClient();
  const [loaded, orders] = await Promise.all([
    loadUser(id.data.id),
    load(adminOrderListSchema, () =>
      client.GET('/admin/orders', {
        params: { query: { userId: id.data.id, limit: LATEST_ORDERS } },
      }),
    ),
  ]);
  if (!loaded.ok && loaded.error.status === 404) notFound();
  const t = await getTranslations('Users');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const user = loaded.data;
  const view = user.role === 'customer' ? 'customers' : 'staff';
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link
          href={usersHref({ view })}
          className="self-start text-sm underline underline-offset-4"
        >
          ← {t(`views.${view}`)}
        </Link>
        <h1 className="text-2xl font-semibold break-words">
          {user.lastName} {user.firstName}
        </h1>
        <UserAccount user={user} />
      </div>
      <UserForms user={user} own={user.id === staff.id} />
      <UserOrders email={user.deletedAt === null ? user.email : null} loaded={orders} />
    </div>
  );
}
