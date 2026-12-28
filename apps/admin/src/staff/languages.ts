import { DEFAULT_LOCALE, SHOP_LOCALES } from '@shop/contracts';
import type { ShopLocale } from '@shop/contracts';

/** A form's texts by field name: `nameUk`, `nameEn`. */
export type FormTexts = Readonly<Record<string, string>>;

/** A field that holds a list of texts in every language, such as a product's own rows. */
export interface ListField {
  readonly name: string;
  /** How many of its texts have Ukrainian but not this language. */
  readonly untranslated: (value: string, language: ShopLocale) => number;
}

const suffix = (language: ShopLocale) => `${language.charAt(0).toUpperCase()}${language.slice(1)}`;

export function fieldIn(language: ShopLocale, name: string): string {
  return `${name}${suffix(language)}`;
}

/** The language a field is in; `undefined` for one without any, such as a category. */
export function languageOf(field: string, list?: ListField): ShopLocale | undefined {
  // A list's refusals are about its Ukrainian texts: only those are required.
  if (field === list?.name) return DEFAULT_LOCALE;
  return SHOP_LOCALES.find((language) => field.endsWith(suffix(language)));
}

/** How many texts have Ukrainian but no translation. One without both is nothing to translate. */
export function untranslated(texts: FormTexts, language: ShopLocale, list?: ListField): number {
  if (language === DEFAULT_LOCALE) return 0;
  const ending = suffix(DEFAULT_LOCALE);
  const single = Object.entries(texts).filter(([field, text]) => {
    if (!field.endsWith(ending) || text.trim() === '') return false;
    return texts[fieldIn(language, field.slice(0, -ending.length))]?.trim() === '';
  }).length;
  return single + (list?.untranslated(texts[list.name] ?? '', language) ?? 0);
}

/** The languages with a refused field, Ukrainian first. */
export function languagesOf(errors: object | undefined, list?: ListField): ShopLocale[] {
  const refused = Object.keys(errors ?? {}).map((field) => languageOf(field, list));
  return SHOP_LOCALES.filter((language) => refused.includes(language));
}
