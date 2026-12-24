import { adminDiscountCodeListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription, buttonVariants } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { DiscountFilters } from '../../../discounts/discount-filters';
import { DiscountResults } from '../../../discounts/discount-results';
import { discountsHref, parseDiscountsView, toApiQuery } from '../../../discounts/list-query';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Discounts');
  return { title: t('title') };
}

/** Every discount code, newest first (#487); the address holds the filters. */
export default async function DiscountsPage({ searchParams }: PageProps<'/discounts'>) {
  await requireStaff();
  const t = await getTranslations('Discounts');
  const params = await searchParams;
  const view = parseDiscountsView(params);
  const client = await getApiClient();
  const loaded = await load(adminDiscountCodeListSchema, () =>
    client.GET('/admin/discount-codes', { params: { query: toApiQuery(view) } }),
  );
  // Everything else in the query is checked above, so a 400 is a page marker the API cannot read.
  const { cursor, ...firstPage } = view;
  if (!loaded.ok && loaded.error.status === 400 && cursor !== undefined) {
    redirect(discountsHref(firstPage));
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <Link
          href="/discounts/new"
          className={buttonVariants({ className: 'mt-2 h-10 self-start px-4' })}
        >
          {t('add')}
        </Link>
      </div>
      {params.done === 'deleted' && (
        <Alert role="status">
          <AlertDescription>{t('deleted')}</AlertDescription>
        </Alert>
      )}
      <DiscountFilters view={view} />
      <DiscountResults view={view} loaded={loaded} />
    </div>
  );
}
