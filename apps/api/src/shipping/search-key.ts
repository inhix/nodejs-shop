/**
 * The form names are searched in (#241, decision 6): lower-case, every apostrophe written the
 * same way, single spaces. Ukrainian names use several apostrophes (’ ʼ ' ` ‘) for the same
 * letter break, e.g. "Кам'янське" and "Кам’янське"; a customer types whichever their keyboard
 * gives. 4c-2 searches by prefix on this value.
 */
export function searchKey(text: string): string {
  return text
    .toLocaleLowerCase('uk-UA')
    .replaceAll(/[’ʼ`‘´]/g, "'")
    .replaceAll(/\s+/g, ' ')
    .trim();
}
