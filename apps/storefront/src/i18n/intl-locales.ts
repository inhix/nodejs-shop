import type { Locale } from '@shop/contracts';

/** How numbers and dates are written in each language: "1 250,50" and "22.12.2026" in the shop's region. */
export const INTL_LOCALES: Readonly<Record<Locale, string>> = {
  uk: 'uk-UA',
  en: 'en-GB',
  ru: 'ru-UA',
};
