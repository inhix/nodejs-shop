import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@shop/contracts';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { ResetPassword } from '../../../account/reset-password';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Recovery' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** Password reset (#316): the address the API emails, `/reset-password#token=…`. */
export default async function ResetPasswordPage() {
  const t = await getTranslations('Recovery');
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('title')}
      </h1>
      <ResetPassword passwordLength={{ min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH }} />
    </div>
  );
}
