import { hasLocale } from 'next-intl';
import { getRequestConfig } from 'next-intl/server';
import { notFound } from 'next/navigation';
import * as rootParams from 'next/root-params';

import { MESSAGES } from './messages';
import { routing } from './routing';

/**
 * next-intl's per-request configuration, found by the plugin in next.config.ts. The locale comes
 * from the `[locale]` root segment, unless a caller passes one (`getTranslations({ locale })`).
 * An unknown locale is a 404, like any other unknown URL.
 */
export default getRequestConfig(async ({ locale }) => {
  const requested = locale ?? (await rootParams.locale());
  if (!hasLocale(routing.locales, requested)) {
    notFound();
  }
  return {
    locale: requested,
    messages: await MESSAGES[requested](),
    // The shop's time zone, not the server's (UTC in the container): dates read the same on the
    // server and in the browser.
    timeZone: 'Europe/Kyiv',
  };
});
