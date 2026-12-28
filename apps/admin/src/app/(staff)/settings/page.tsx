import { adminContactLinksSchema, adminLanguagesSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { ContactLinksForm } from '../../../settings/contact-links-form';
import { LanguagesForm } from '../../../settings/languages-form';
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
  const [links, languages] = await Promise.all([
    load(adminContactLinksSchema, () => client.GET('/admin/contact-links')),
    load(adminLanguagesSchema, () => client.GET('/admin/languages')),
  ]);
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {links.ok && languages.ok ? (
        <div className="flex flex-col gap-10">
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
