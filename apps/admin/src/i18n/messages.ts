import type { Locale, Messages } from 'next-intl';

/**
 * Message loaders per language. `messages/uk.json` defines the keys (see `app-config.ts`): one
 * missing from another language is a type error. `messages.spec.ts` checks the rest.
 */
export const MESSAGES: Record<Locale, () => Promise<Messages>> = {
  uk: () => import('../../messages/uk.json').then((module) => module.default),
  ru: () => import('../../messages/ru.json').then((module) => module.default),
};
