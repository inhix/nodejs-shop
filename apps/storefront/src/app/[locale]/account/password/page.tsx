import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@shop/contracts';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { ChangePasswordForm } from '../../../../account/change-password-form';
import { owesCode, requireAccount } from '../../../../account/require-account';
import { StaffCodeForm } from '../../../../account/staff-code-form';
import { siteLocale } from '../../../../i18n/site-locale';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Account' });
  return { title: t('passwordTitle'), robots: { index: false, follow: false } };
}

/** Changing the password (#336): this browser stays signed in, every other one is signed out. */
export default async function AccountPasswordPage() {
  const locale = siteLocale(await getLocale());
  const t = await getTranslations('Account');
  const me = await requireAccount(locale, '/account/password');
  return (
    <div className="flex max-w-md flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('passwordTitle')}
      </h1>
      {owesCode(me) ? (
        <StaffCodeForm />
      ) : (
        <ChangePasswordForm
          passwordLength={{ min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH }}
        />
      )}
    </div>
  );
}
