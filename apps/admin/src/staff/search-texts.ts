import type { LocalizedText } from '@shop/contracts';

/** What staff write for search engines about a product or a category (#630). */
export const SEARCH_FIELDS = [
  'seoTitleUk',
  'seoTitleEn',
  'seoDescriptionUk',
  'seoDescriptionEn',
] as const;

export type SearchField = (typeof SEARCH_FIELDS)[number];
type Typed = Readonly<Record<SearchField, string>>;

/** Why one was refused: message keys under the form's `errors`. */
export type SearchFieldProblem = 'seo_uk_required' | 'seo_invalid';

interface Saved {
  readonly seoTitle: LocalizedText | null;
  readonly seoDescription: LocalizedText | null;
}

/** The saved texts as the form's fields hold them. */
export function searchFieldsOf({ seoTitle, seoDescription }: Saved): Record<SearchField, string> {
  return {
    seoTitleUk: seoTitle?.uk ?? '',
    seoTitleEn: seoTitle?.en ?? '',
    seoDescriptionUk: seoDescription?.uk ?? '',
    seoDescriptionEn: seoDescription?.en ?? '',
  };
}

/** The request's texts; `null` when both languages are empty. */
export function searchInput(typed: Typed) {
  return {
    seoTitle: text(typed.seoTitleUk, typed.seoTitleEn),
    seoDescription: text(typed.seoDescriptionUk, typed.seoDescriptionEn),
  };
}

/** The field a refused `seoTitle.uk` or `seoDescription.en` is about, and what it says there. */
export function searchFieldAt(
  path: string,
  typed: Typed,
): readonly [SearchField, SearchFieldProblem] | undefined {
  const [, name, language] = /^(seoTitle|seoDescription)(?:\.(uk|en))?$/.exec(path) ?? [];
  if (name === undefined) return undefined;
  const base = name === 'seoTitle' ? 'seoTitle' : 'seoDescription';
  if (language === 'en') return [`${base}En`, 'seo_invalid'];
  return [`${base}Uk`, typed[`${base}Uk`] === '' ? 'seo_uk_required' : 'seo_invalid'];
}

/** English alone is sent too: the API's rule then refuses it at the Ukrainian field. */
function text(uk: string, en: string) {
  if (uk === '' && en === '') return null;
  // Pasted line breaks: search engines show one line.
  const line = (value: string) => value.replace(/\s*\n\s*/g, ' ');
  return { uk: line(uk), ...(en !== '' && { en: line(en) }) };
}
