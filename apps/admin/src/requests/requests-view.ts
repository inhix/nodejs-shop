export const PAGE_SIZE = 40;

export const REQUEST_STATES = ['open', 'done'] as const;

/** What the page of requests shows, as its address says. */
export interface RequestsView {
  readonly state: (typeof REQUEST_STATES)[number];
  readonly cursor?: string;
}

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

/** Reads the page's address. As on the orders page, what makes no sense is left out. */
export function parseRequestsView({ state, cursor }: SearchParams): RequestsView {
  return {
    state: REQUEST_STATES.find((known) => known === state) ?? 'open',
    ...(typeof cursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(cursor) && { cursor }),
  };
}

/** The page's address for a view; `parseRequestsView` reads it back. */
export function requestsHref({ state, cursor }: RequestsView): string {
  const query = new URLSearchParams({
    ...(state !== 'open' && { state }),
    ...(cursor !== undefined && { cursor }),
  }).toString();
  return query === '' ? '/requests' : `/requests?${query}`;
}
