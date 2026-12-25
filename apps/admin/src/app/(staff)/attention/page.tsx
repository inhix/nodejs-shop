import { attentionListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { AttentionResults } from '../../../attention/attention-results';
import { attentionHref, PAGE_SIZE, parseCursor } from '../../../attention/attention-view';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Attention');
  return { title: t('title') };
}

/** Everything that waits for a person, in one list (#477 V3). */
export default async function AttentionPage({ searchParams }: PageProps<'/attention'>) {
  await requireStaff();
  const t = await getTranslations('Attention');
  const cursor = parseCursor(await searchParams);
  const client = await getApiClient();
  const loaded = await load(attentionListSchema, () =>
    client.GET('/admin/attention', {
      params: { query: { limit: PAGE_SIZE, ...(cursor !== undefined && { cursor }) } },
    }),
  );
  // A 400 is a page marker the API cannot read.
  if (!loaded.ok && loaded.error.status === 400 && cursor !== undefined) redirect(attentionHref());
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{t('about')}</p>
      <AttentionResults cursor={cursor} loaded={loaded} />
    </div>
  );
}
