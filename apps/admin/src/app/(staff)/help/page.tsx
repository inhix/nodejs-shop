import { guideFor } from '@shop/staff-guide';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { GuideContents } from '../../../help/guide-contents';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Help');
  return { title: t('title') };
}

/** The written guide to the admin (#550). */
export default async function HelpPage() {
  const user = await requireStaff();
  const t = await getTranslations('Help');
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p>{t('about')}</p>
      {user !== null && <GuideContents guide={guideFor(user.role, await getLocale())} />}
    </div>
  );
}
