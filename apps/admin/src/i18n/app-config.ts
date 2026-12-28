import type messages from '../../messages/uk.json';
import type { StaffLanguage } from './languages';

// Types next-intl's API: `t('Login.title')` with a key missing from messages/uk.json is a type error.
declare module 'next-intl' {
  interface AppConfig {
    Locale: StaffLanguage;
    Messages: typeof messages;
  }
}
