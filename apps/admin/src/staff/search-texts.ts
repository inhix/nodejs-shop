import type { LocalizedText } from '@shop/contracts';

import { fieldIn, fieldsWith, inEvery, textFrom, TRANSLATIONS, typedAnywhere } from './languages';

/** What staff write for search engines about a product or a category (#630). */
export const SEARCH_FIELDS = inEvery('seoTitle', 'seoDescription');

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
  return { ...fieldsWith('seoTitle', seoTitle), ...fieldsWith('seoDescription', seoDescription) };
}

/** The request's texts; `null` when it is empty in every language. */
export function searchInput(typed: Typed) {
  return {
    seoTitle: text(typed, 'seoTitle'),
    seoDescription: text(typed, 'seoDescription'),
  };
}

/** The field a refused `seoTitle.uk` or `seoDescription.en` is about, and what it says there. */
export function searchFieldAt(
  path: string,
  typed: Typed,
): readonly [SearchField, SearchFieldProblem] | undefined {
  const base = (['seoTitle', 'seoDescription'] as const).find((name) => path.startsWith(name));
  if (base === undefined) return undefined;
  const language = TRANSLATIONS.find((translation) => path === `${base}.${translation}`);
  if (language !== undefined) return [fieldIn(language, base), 'seo_invalid'];
  return [`${base}Uk`, typed[`${base}Uk`] === '' ? 'seo_uk_required' : 'seo_invalid'];
}

/** A translation alone is sent too: the API's rule then refuses it at the Ukrainian field. */
function text(typed: Typed, name: 'seoTitle' | 'seoDescription') {
  if (!typedAnywhere(typed, name)) return null;
  // Pasted line breaks: search engines show one line.
  const lines = Object.fromEntries(
    Object.entries(typed).map(([field, value]) => [field, value.replace(/\s*\n\s*/g, ' ')]),
  ) as Typed;
  return textFrom(lines, name);
}
