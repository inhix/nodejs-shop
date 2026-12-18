import type { Locale, Messages } from 'next-intl';

/**
 * Message loaders per locale. `messages/uk.json` defines the keys (see `app-config.ts`); typing
 * the English file as `Messages` makes a key missing from it a type error. Keys that exist only
 * in English are caught by `messages.spec.ts`.
 */
export const MESSAGES: Record<Locale, () => Promise<Messages>> = {
  uk: () => import('../../messages/uk.json').then((module) => module.default),
  en: () => import('../../messages/en.json').then((module) => module.default),
};
