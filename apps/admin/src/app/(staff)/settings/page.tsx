import {
  adminContactLinksSchema,
  adminInfoLineSchema,
  adminLanguagesSchema,
  adminOpeningHoursSchema,
} from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { ContactLinksForm } from '../../../settings/contact-links-form';
import { InfoLineForm } from '../../../settings/info-line-form';
import { LanguagesForm } from '../../../settings/languages-form';
import { OpeningHoursForm } from '../../../settings/opening-hours-form';
import { AdminsOnly } from '../../../staff/admins-only';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Settings');
  return { title: t('title') };
}

/** What an administrator sets for the whole shop (ADR 0048). The API decides who may. */
export default async function SettingsPage() {
  const user = await requireStaff();
  const t = await getTranslations('Settings');
  if (user?.role !== 'admin') return <AdminsOnly title={t('title')} />;
  const client = await getApiClient();
  const [line, hours, links, languages] = await Promise.all([
    load(adminInfoLineSchema, () => client.GET('/admin/info-line')),
    load(adminOpeningHoursSchema, () => client.GET('/admin/opening-hours')),
    load(adminContactLinksSchema, () => client.GET('/admin/contact-links')),
    load(adminLanguagesSchema, () => client.GET('/admin/languages')),
  ]);
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {line.ok && hours.ok && links.ok && languages.ok ? (
        <div className="flex flex-col gap-10">
          <InfoLineForm line={line.data} />
          <OpeningHoursForm hours={hours.data} />
          <ContactLinksForm links={links.data} />
          <LanguagesForm languages={languages.data} />
        </div>
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
