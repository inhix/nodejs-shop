import { adminSearchesSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { SearchLists } from '../../../searches/search-lists';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Searches');
  return { title: t('title') };
}

/** Popular searches and the hidden ones (#488, ADR 0035). */
export default async function SearchesPage() {
  await requireStaff();
  const t = await getTranslations('Searches');
  const client = await getApiClient();
  const loaded = await load(adminSearchesSchema, () => client.GET('/admin/searches'));
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {loaded.ok ? (
        <SearchLists {...loaded.data} />
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
