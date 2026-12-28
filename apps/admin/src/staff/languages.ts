import { DEFAULT_LOCALE, LOCALES, TRANSLATION_LOCALES } from '@shop/contracts';
import type { Locale, LocalizedText } from '@shop/contracts';

/** The languages a text may be translated into. Ukrainian is the original, and required. */
export const TRANSLATIONS = TRANSLATION_LOCALES;

export type Translation = (typeof TRANSLATIONS)[number];

/** A form's texts by field name: `nameUk`, `nameEn`. */
export type FormTexts = Readonly<Record<string, string>>;

/** A field that holds a list of texts in every language, such as a product's own rows. */
export interface ListField {
  readonly name: string;
  /** How many of its texts have Ukrainian but not this language. */
  readonly untranslated: (value: string, language: Locale) => number;
}

/** The field of a text in one language: `name` in English is `nameEn`. */
export type FieldIn<
  Name extends string,
  Language extends Locale,
> = `${Name}${Capitalize<Language>}`;

function suffix<Language extends Locale>(language: Language) {
  return `${language.charAt(0).toUpperCase()}${language.slice(1)}` as Capitalize<Language>;
}

export function fieldIn<Name extends string, Language extends Locale>(
  language: Language,
  name: Name,
): FieldIn<Name, Language> {
  return `${name}${suffix(language)}`;
}

/** Each text's fields in every language. */
export function inEvery<Name extends string>(...names: readonly Name[]): FieldIn<Name, Locale>[] {
  return names.flatMap((name) => LOCALES.map((language) => fieldIn(language, name)));
}

type TextIn<Name extends string> = Readonly<Record<FieldIn<Name, Locale>, string>>;

/** A saved text as its fields hold it: one that is not there is empty. */
export function fieldsWith<Name extends string>(
  name: Name,
  text: LocalizedText | null | undefined,
): Record<FieldIn<Name, Locale>, string> {
  return Object.fromEntries(
    LOCALES.map((language) => [fieldIn(language, name), text?.[language] ?? '']),
  ) as Record<FieldIn<Name, Locale>, string>;
}

/** What was typed as a request has it: an empty translation is left out, Ukrainian never is. */
export function textFrom<Name extends string>(
  typed: TextIn<NoInfer<Name>>,
  name: Name,
): LocalizedText {
  return localized(
    Object.fromEntries(
      LOCALES.map((language) => [language, typed[fieldIn(language, name)]]),
    ) as Record<Locale, string>,
  );
}

export function localized(texts: Readonly<Record<Locale, string>>): LocalizedText {
  return {
    uk: texts.uk,
    ...Object.fromEntries(
      TRANSLATIONS.flatMap((language) =>
        texts[language].trim() === '' ? [] : [[language, texts[language]]],
      ),
    ),
  };
}

/** Whether a text was typed in any language. */
export function typedAnywhere<Name extends string>(
  typed: TextIn<NoInfer<Name>>,
  name: Name,
): boolean {
  return LOCALES.some((language) => typed[fieldIn(language, name)] !== '');
}

/** Whether a text was typed, but not in Ukrainian: that cannot be saved. */
export function lacksUkrainian<Name extends string>(
  typed: TextIn<NoInfer<Name>>,
  name: Name,
): boolean {
  return typed[fieldIn(DEFAULT_LOCALE, name)] === '' && typedAnywhere(typed, name);
}

/** The language a field is in; `undefined` for one without any, such as a category. */
export function languageOf(field: string, list?: ListField): Locale | undefined {
  // A list's refusals are about its Ukrainian texts: only those are required.
  if (field === list?.name) return DEFAULT_LOCALE;
  return LOCALES.find((language) => field.endsWith(suffix(language)));
}

/** How many texts have Ukrainian but no translation. One without both is nothing to translate. */
export function untranslated(texts: FormTexts, language: Locale, list?: ListField): number {
  if (language === DEFAULT_LOCALE) return 0;
  const ending = suffix(DEFAULT_LOCALE);
  const single = Object.entries(texts).filter(([field, text]) => {
    if (!field.endsWith(ending) || text.trim() === '') return false;
    return texts[fieldIn(language, field.slice(0, -ending.length))]?.trim() === '';
  }).length;
  return single + (list?.untranslated(texts[list.name] ?? '', language) ?? 0);
}

/** The languages with a refused field, Ukrainian first. */
export function languagesOf(errors: object | undefined, list?: ListField): Locale[] {
  const refused = Object.keys(errors ?? {}).map((field) => languageOf(field, list));
  return LOCALES.filter((language) => refused.includes(language));
}
