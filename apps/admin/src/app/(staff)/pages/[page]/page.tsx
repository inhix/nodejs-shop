import {
  adminContactDetailsSchema,
  adminHomePageSchema,
  adminTextPageSchema,
  EDITED_PAGES,
  pageVersionDetailSchema,
  pageVersionListSchema,
} from '@shop/contracts';
import type { EditedPage } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../../api-client';
import { ContactDetailsForm } from '../../../../shop-pages/contact-details-form';
import { valuesOf } from '../../../../shop-pages/page-fields';
import { PageForm } from '../../../../shop-pages/page-form';
import { PageHistory } from '../../../../shop-pages/page-history';
import { AdminsOnly } from '../../../../staff/admins-only';
import { requireStaff } from '../../../../staff/current-staff';

type Props = PageProps<'/pages/[page]'>;

function editedPage(name: string): EditedPage {
  return EDITED_PAGES.find((page) => page === name) ?? notFound();
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const t = await getTranslations('Pages');
  return { title: t(`names.${editedPage((await params).page)}`) };
}

/** One page of the shop: its texts, its earlier versions and, for the contacts, phone and hours. */
export default async function EditPagePage({ params, searchParams }: Props) {
  const user = await requireStaff();
  const page = editedPage((await params).page);
  const t = await getTranslations('Pages');
  const title = t(`names.${page}`);
  if (user?.role !== 'admin') return <AdminsOnly title={title} />;
  const { version: asked, restored } = await searchParams;
  const client = await getApiClient();
  const path = { page };
  const [current, versions, open, details] = await Promise.all([
    page === 'home'
      ? load(adminHomePageSchema, () => client.GET('/admin/home-page'))
      : load(adminTextPageSchema, () =>
          client.GET('/admin/pages/{page}', { params: { path: { page } } }),
        ),
    load(pageVersionListSchema, () =>
      client.GET('/admin/page-versions/{page}', { params: { path } }),
    ),
    typeof asked === 'string' && /^[1-9]\d{0,8}$/.test(asked)
      ? load(pageVersionDetailSchema, () =>
          client.GET('/admin/page-versions/{page}/{version}', {
            params: { path: { page, version: asked } },
          }),
        )
      : undefined,
    page === 'contacts'
      ? load(adminContactDetailsSchema, () => client.GET('/admin/contact-details'))
      : undefined,
  ]);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/pages" className="self-start text-sm underline underline-offset-4">
          {t('back')}
        </Link>
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="max-w-3xl text-muted-foreground">{t(`contents.${page}`)}</p>
      </div>
      {current.ok && restored === String(current.data.version) && (
        <Alert role="status" className="max-w-3xl">
          <AlertDescription>{t('restored')}</AlertDescription>
        </Alert>
      )}
      {current.ok && versions.ok && (details === undefined || details.ok) ? (
        <div className="flex flex-col gap-10">
          <PageForm
            // A restored version starts the form anew.
            key={typeof restored === 'string' ? restored : 'form'}
            page={page}
            version={current.data.version}
            saved={valuesOf(page, current.data)}
            outdated={current.data.outdated}
            {...('printing' in current.data && { printing: current.data.printing })}
          />
          {details !== undefined && <ContactDetailsForm details={details.data} />}
          <PageHistory
            page={page}
            versions={versions.data.items}
            open={open?.ok === true ? open.data : undefined}
            restored={typeof restored === 'string' ? restored : undefined}
          />
        </div>
      ) : (
        <Alert variant="destructive" className="max-w-3xl">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
