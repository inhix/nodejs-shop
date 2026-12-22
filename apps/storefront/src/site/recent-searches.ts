/**
 * The last searches, kept only in this browser's localStorage (#351, decision 7 of #346): the
 * search panel shows them, nothing sends them anywhere. The list is newest first, at most
 * `RECENT_LIMIT` long, and holds each query once whatever its case.
 */
export const RECENT_LIMIT = 5;
export const RECENT_KEY = 'recent-searches';
/** The header's search field takes at most 100 characters, like the API's `q`. */
const MAX_QUERY_LENGTH = 100;

const same = (a: string, b: string) => a.toLocaleLowerCase('uk') === b.toLocaleLowerCase('uk');

/** The list with `query` first, its older copies dropped, cut to the limit. */
export function addRecent(list: readonly string[], query: string): string[] {
  const trimmed = query.trim();
  if (trimmed === '') return [...list];
  return [trimmed, ...list.filter((item) => !same(item, trimmed))].slice(0, RECENT_LIMIT);
}

export function removeRecent(list: readonly string[], query: string): string[] {
  return list.filter((item) => !same(item, query));
}

/**
 * What the storage holds, or an empty list for anything else: the value can be edited by hand,
 * written by an older version, or missing because storage is turned off.
 */
export function readRecent(storage: Pick<Storage, 'getItem'> | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(RECENT_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is string =>
          typeof item === 'string' && item.trim() !== '' && item.length <= MAX_QUERY_LENGTH,
      )
      .slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

/** Saves the list; a full or disabled storage only means the list is not remembered. */
export function writeRecent(storage: Pick<Storage, 'setItem'> | undefined, list: string[]): void {
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // Private mode or a full quota: searching works the same without the list.
  }
}

/** The browser's localStorage, or nothing where reading it throws (some privacy settings). */
export function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
