import { adminUserListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { requireStaff } from '../../../staff/current-staff';
import { parseUsersView, toApiQuery, usersHref } from '../../../users/list-query';
import { UserFilters } from '../../../users/user-filters';
import { UserResults } from '../../../users/user-results';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Users');
  return { title: t('title') };
}

/** Accounts, newest first (#481): staff, or customers. For administrators; the API decides. */
export default async function UsersPage({ searchParams }: PageProps<'/users'>) {
  const user = await requireStaff();
  const t = await getTranslations('Users');
  if (user?.role !== 'admin') {
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <Alert>
          <AlertDescription>{t('adminsOnly')}</AlertDescription>
        </Alert>
      </div>
    );
  }
  const view = parseUsersView(await searchParams);
  const client = await getApiClient();
  const loaded = await load(adminUserListSchema, () =>
    client.GET('/admin/users', { params: { query: toApiQuery(view) } }),
  );
  // Everything else in the query is checked above, so a 400 is a page marker the API cannot read.
  const { cursor, ...firstPage } = view;
  if (!loaded.ok && loaded.error.status === 400 && cursor !== undefined) {
    redirect(usersHref(firstPage));
  }
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <UserFilters view={view} />
      <UserResults view={view} loaded={loaded} />
    </div>
  );
}
