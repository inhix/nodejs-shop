/**
 * Recipient names (#245, ADR 0020). Nova Poshta refuses a parcel the recipient pays for unless
 * the names are in Cyrillic, and the waybill must match the recipient's ID, so checkout accepts
 * Ukrainian letters only: no Latin, no Russian-only letters (ы э ъ ё), which ID documents in
 * Ukraine do not use.
 */

/** The Ukrainian alphabet: А–Щ minus the Russian Ъ Ы Э (U+042A–U+042D), plus Ь Ю Я Ґ Є І Ї. */
const LETTER = '[А-ЩЬЮЯҐЄІЇа-щьюяґєії]';

/** Letters, joined by single apostrophes, hyphens or spaces: "Кам'янська-Іваненко". */
const NAME = new RegExp(`^${LETTER}+(?:['\\- ]${LETTER}+)*$`, 'u');

/**
 * The name as stored: every apostrophe style as `'`, runs of spaces as one, trimmed; or
 * undefined when it is not in Ukrainian letters.
 */
export function recipientName(input: string): string | undefined {
  const name = input
    .replaceAll(/[’ʼ`‘´]/g, "'")
    .replaceAll(/\s+/g, ' ')
    .trim();
  return NAME.test(name) ? name : undefined;
}
