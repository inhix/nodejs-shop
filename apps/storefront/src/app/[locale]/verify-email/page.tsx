import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { VerifyEmail } from '../../../account/verify-email';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Verify' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** Email verification (#316): the address the API emails, `/verify-email#token=…`. */
export default async function VerifyEmailPage() {
  const t = await getTranslations('Verify');
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('title')}
      </h1>
      <VerifyEmail />
    </div>
  );
}
