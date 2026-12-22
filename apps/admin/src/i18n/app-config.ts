import type messages from '../../messages/uk.json';

// Types next-intl's API: `t('Login.title')` with a key missing from messages/uk.json is a type error.
declare module 'next-intl' {
  interface AppConfig {
    Locale: 'uk';
    Messages: typeof messages;
  }
}
