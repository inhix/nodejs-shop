import { getRequestConfig } from 'next-intl/server';
import { cookies } from 'next/headers';

import { LANGUAGE_COOKIE } from './language-cookie';
import { staffLanguage } from './languages';
import { MESSAGES } from './messages';

/**
 * next-intl's per-request configuration, found by the plugin in next.config.ts. The language is the
 * staff member's own, never in the address: a link one sends another opens in the reader's (ADR 0054).
 */
export default getRequestConfig(async () => {
  const locale = staffLanguage((await cookies()).get(LANGUAGE_COOKIE)?.value);
  return {
    locale,
    messages: await MESSAGES[locale](),
    // The shop's time zone, not the server's (UTC in the container).
    timeZone: 'Europe/Kyiv',
  };
});
