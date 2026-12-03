/**
 * Ukrainian to Latin, per the official transliteration (Cabinet of Ministers of Ukraine
 * resolution No. 55 of 27 January 2010), used for passports and road signs. Letters with two
 * forms use the first at the start of a word, the second elsewhere.
 */
const LETTERS: Readonly<
  Record<string, string | readonly [atWordStart: string, elsewhere: string]>
> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'h',
  ґ: 'g',
  д: 'd',
  е: 'e',
  є: ['ye', 'ie'],
  ж: 'zh',
  з: 'z',
  и: 'y',
  і: 'i',
  ї: ['yi', 'i'],
  й: ['y', 'i'],
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ь: '',
  ю: ['yu', 'iu'],
  я: ['ya', 'ia'],
  // Letters of Russian, not Ukrainian, that product names still use (#111).
  ё: 'e',
  ы: 'y',
  э: 'e',
  ъ: '',
  // The apostrophe (in its several forms) is dropped.
  "'": '',
  '’': '',
  ʼ: '',
};

const MAX_SLUG_LENGTH = 100;

export function transliterate(text: string): string {
  const lower = text.toLowerCase();
  let result = '';
  for (let index = 0; index < lower.length; index += 1) {
    const letter = lower.charAt(index);
    const previous = index === 0 ? '' : lower.charAt(index - 1);
    // "зг" is written "zgh", so it is not read as "zh" (e.g. Згорани -> Zghorany).
    if (letter === 'г' && previous === 'з') {
      result += 'gh';
      continue;
    }
    const mapping = LETTERS[letter];
    if (mapping === undefined) {
      result += letter;
    } else if (typeof mapping === 'string') {
      result += mapping;
    } else {
      // An apostrophe is inside a word (Знам’янка -> znamianka), not a word boundary.
      const atWordStart = index === 0 || !/[\p{L}'’ʼ]/u.test(previous);
      result += atWordStart ? mapping[0] : mapping[1];
    }
  }
  return result;
}

/**
 * A URL slug from a name: transliterated, lowercase, words joined by single hyphens, at most
 * 100 characters (the `slugSchema` rule). Empty when the name has no letters or digits.
 */
export function slugify(name: string): string {
  return (
    transliterate(name.normalize('NFC'))
      // Latin letters with accents lose them (Café -> cafe). Only after transliterating:
      // decomposing first would turn «й» into «и» and change its rule (#111).
      .normalize('NFD')
      .replaceAll(/\p{M}/gu, '')
      .replaceAll(/[^a-z0-9]+/g, '-')
      .slice(0, MAX_SLUG_LENGTH)
      .replaceAll(/^-+|-+$/g, '')
  );
}
