import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@shop/contracts';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { RegisterForm } from '../../../account/auth-forms';
import { safeNextPath } from '../../../account/next-path';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Auth' });
  return { title: t('registerTitle'), robots: { index: false, follow: false } };
}

/** Create an account (#314). The account's language is this page's. */
export default async function RegisterPage({ searchParams }: PageProps<'/[locale]/register'>) {
  const t = await getTranslations('Auth');
  const next = safeNextPath((await searchParams).next);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('registerTitle')}
      </h1>
      <RegisterForm
        next={next}
        passwordLength={{ min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH }}
      />
    </div>
  );
}
