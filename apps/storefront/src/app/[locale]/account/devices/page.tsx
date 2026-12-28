import { activeSessionListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { deviceName } from '../../../../account/device-name';
import { SignOutDeviceForm, SignOutOthersForm } from '../../../../account/device-forms';
import { owesCode, requireAccount } from '../../../../account/require-account';
import { StaffCodeForm } from '../../../../account/staff-code-form';
import { getApiClient } from '../../../../api-client';
import { orderTime } from '../../../../checkout/order-page-rules';
import { redirect } from '../../../../i18n/navigation';
import { siteLocale } from '../../../../i18n/site-locale';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Account' });
  return { title: t('devicesTitle'), robots: { index: false, follow: false } };
}

/**
 * The devices the account is signed in on (#336, decision 4), most recently used first: this
 * one marked, the others with "Вийти", and "Вийти на всіх інших пристроях".
 */
export default async function AccountDevicesPage() {
  const locale = siteLocale(await getLocale());
  const t = await getTranslations('Account');
  const me = await requireAccount(locale, '/account/devices');
  const client = await getApiClient();
  const sessions = await load(activeSessionListSchema, () => client.GET('/me/sessions'));
  if (!sessions.ok && sessions.error.status === 401) {
    redirect({ href: { pathname: '/login', query: { next: '/account/devices' } }, locale });
  }
  const needsCode = owesCode(me);
  const others = sessions.ok ? sessions.data.items.filter((session) => !session.current) : [];
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('devicesTitle')}
      </h1>
      {!sessions.ok && (
        <Alert variant="destructive">
          <AlertDescription>{t('devicesUnavailable')}</AlertDescription>
        </Alert>
      )}
      {sessions.ok && (
        <ul className="flex flex-col divide-y rounded-md border">
          {sessions.data.items.map((session) => {
            const name = deviceName(session.userAgent);
            const label =
              [name.browser, name.system].filter((part) => part !== null).join(', ') ||
              t('unknownDevice');
            return (
              <li
                key={session.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3"
              >
                <div className="flex flex-col">
                  <span className="font-medium">{label}</span>
                  <span className="text-sm text-muted-foreground">
                    {session.current
                      ? t('thisDevice')
                      : t('lastSeen', { time: orderTime(session.lastSeenAt, locale) })}
                  </span>
                </div>
                {!session.current && !needsCode && (
                  <SignOutDeviceForm sessionId={session.id} label={label} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {others.length > 0 && (needsCode ? <StaffCodeForm /> : <SignOutOthersForm />)}
    </div>
  );
}
