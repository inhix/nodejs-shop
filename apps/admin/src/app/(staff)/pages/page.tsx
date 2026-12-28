import { EDITED_PAGES } from '@shop/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { AdminsOnly } from '../../../staff/admins-only';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Pages');
  return { title: t('title') };
}

/** The shop's pages an administrator can edit (#734, ADR 0053). */
export default async function PagesPage() {
  const user = await requireStaff();
  const t = await getTranslations('Pages');
  if (user?.role !== 'admin') return <AdminsOnly title={t('title')} />;
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p className="text-muted-foreground">{t('about')}</p>
      <ul className="flex flex-col divide-y border-y">
        {EDITED_PAGES.map((page) => (
          <li key={page} className="flex flex-col gap-1 py-3">
            <Link
              href={`/pages/${page}`}
              className="self-start font-medium underline underline-offset-4"
            >
              {t(`names.${page}`)}
            </Link>
            <span className="text-sm text-muted-foreground">{t(`contents.${page}`)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
