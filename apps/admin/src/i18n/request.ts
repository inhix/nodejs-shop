import { getRequestConfig } from 'next-intl/server';

/**
 * next-intl's per-request configuration, found by the plugin in next.config.ts. Staff work in
 * Ukrainian only, so there is one locale and no locale routing (ADR 0025); the copy still lives
 * in `messages/uk.json`, so another language needs no change to the components.
 */
export default getRequestConfig(async () => ({
  locale: 'uk',
  messages: (await import('../../messages/uk.json')).default,
  // The shop's time zone, not the server's (UTC in the container).
  timeZone: 'Europe/Kyiv',
}));
