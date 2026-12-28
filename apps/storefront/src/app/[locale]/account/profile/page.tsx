import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { ProfileForm } from '../../../../account/profile-form';
import { requireAccount } from '../../../../account/require-account';
import { siteLocale } from '../../../../i18n/site-locale';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Account' });
  return { title: t('profileTitle'), robots: { index: false, follow: false } };
}

/** "Особисті дані" (#400): the name, patronymic and phone that checkout fills in. */
export default async function AccountProfilePage() {
  const locale = siteLocale(await getLocale());
  const t = await getTranslations('Account');
  const me = await requireAccount(locale, '/account/profile');
  return (
    <div className="flex max-w-md flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('profileTitle')}
      </h1>
      {me.ok ? (
        <>
          <p className="text-muted-foreground">{t('profileIntro')}</p>
          <ProfileForm user={me.data} />
        </>
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
