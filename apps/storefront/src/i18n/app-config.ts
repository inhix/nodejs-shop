import type messages from '../../messages/uk.json';
import type { routing } from './routing';

// Types next-intl's API: `t('Header.home')` with a key missing from messages/uk.json, or
// `<Link locale="de">`, is a type error.
declare module 'next-intl' {
  interface AppConfig {
    Locale: (typeof routing.locales)[number];
    Messages: typeof messages;
  }
}
