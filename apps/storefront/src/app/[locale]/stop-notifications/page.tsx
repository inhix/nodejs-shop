import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { StopNotifications } from '../../../product/stop-notifications';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'StopNotifications' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** The address in the "back in stock" email (#751): `/stop-notifications#token=…`. */
export default async function StopNotificationsPage() {
  const t = await getTranslations('StopNotifications');
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('title')}
      </h1>
      <StopNotifications />
    </div>
  );
}
