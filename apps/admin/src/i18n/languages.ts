/**
 * The languages the admin itself is in, which are not all the shop's (ADR 0054). Ukrainian is the
 * default. Each language's name is in that language, for those who do not read the current one.
 */
export const STAFF_LANGUAGES = { uk: 'Українська', ru: 'Русский' } as const;

export type StaffLanguage = keyof typeof STAFF_LANGUAGES;

/** The admin's language for an account's or a cookie's: Ukrainian for one the admin is not in. */
export function staffLanguage(language: string | undefined): StaffLanguage {
  return language === 'ru' ? 'ru' : 'uk';
}
