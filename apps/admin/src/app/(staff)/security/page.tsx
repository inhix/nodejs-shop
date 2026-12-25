import { secondFactorStatusSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { SecondFactorSettings } from '../../../second-factor/second-factor-settings';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Shell');
  return { title: t('security') };
}

/** The signed-in person's own sign-in security: their second factor (ADR 0037). */
export default async function SecurityPage() {
  const user = await requireStaff();
  // The layout already says that the API could not answer.
  if (user === null) return null;
  const client = await getApiClient();
  const status = await load(secondFactorStatusSchema, () => client.GET('/me/second-factor'));
  const t = await getTranslations('Shell');
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('security')}</h1>
      <SecondFactorSettings codesLeft={status.ok ? status.data.recoveryCodesLeft : undefined} />
    </div>
  );
}
