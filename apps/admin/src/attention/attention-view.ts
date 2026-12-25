export const PAGE_SIZE = 40;

/** The page marker in the address; one that makes no sense is left out, never an error. */
export function parseCursor(
  params: Readonly<Record<string, string | string[] | undefined>>,
): string | undefined {
  const { cursor } = params;
  return typeof cursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(cursor) ? cursor : undefined;
}

/** The list's address; `parseCursor` reads it back. */
export function attentionHref(cursor?: string): string {
  return cursor === undefined ? '/attention' : `/attention?cursor=${cursor}`;
}
