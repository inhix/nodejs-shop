import type { Locale, Messages } from 'next-intl';

/**
 * Message loaders per locale. `messages/uk.json` defines the keys (see `app-config.ts`); typing
 * the others as `Messages` makes a key missing from one a type error. Keys that exist only
 * in a translation are caught by `messages.spec.ts`.
 */
export const MESSAGES: Record<Locale, () => Promise<Messages>> = {
  uk: () => import('../../messages/uk.json').then((module) => module.default),
  en: () => import('../../messages/en.json').then((module) => module.default),
  ru: () => import('../../messages/ru.json').then((module) => module.default),
};
