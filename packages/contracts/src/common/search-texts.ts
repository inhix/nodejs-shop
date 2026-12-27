/** About what Google shows of a page's title and description (#630); it cuts what is longer. */
export const SEARCH_TITLE_LENGTH = 60;
export const SEARCH_DESCRIPTION_LENGTH = 160;

/** A page's description for search engines, from its text: one line, no longer than they show. */
export function searchDescriptionFrom(text: string): string {
  return Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, SEARCH_DESCRIPTION_LENGTH).join('');
}
