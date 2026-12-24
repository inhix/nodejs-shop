export const PAGE_SIZE = 40;

export const SWITCHES = ['on', 'off'] as const;

/** What the discount codes page shows, as its address says. */
export interface DiscountsView {
  /** Part of the code. */
  readonly q?: string;
  /** Turned on or off by staff; not the same as working now, which also needs the dates. */
  readonly state?: (typeof SWITCHES)[number];
  readonly cursor?: string;
}

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

/** Reads the page's address. As on the orders page, what makes no sense is left out. */
export function parseDiscountsView(params: SearchParams): DiscountsView {
  const text = (name: string): string | undefined => {
    const value = params[name];
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed === '' ? undefined : trimmed;
  };
  const typed = text('q');
  const state = SWITCHES.find((option) => option === text('state'));
  const cursor = text('cursor');
  return {
    ...(typed !== undefined && typed.length <= 32 && { q: typed }),
    ...(state !== undefined && { state }),
    ...(cursor !== undefined && /^[A-Za-z0-9_-]{1,512}$/.test(cursor) && { cursor }),
  };
}

export function isFiltered({ q, state }: DiscountsView): boolean {
  return q !== undefined || state !== undefined;
}

/** `GET /admin/discount-codes`' query for the view. */
export function toApiQuery({ state, ...rest }: DiscountsView) {
  return {
    limit: PAGE_SIZE,
    ...rest,
    ...(state !== undefined && { active: state === 'on' ? ('true' as const) : ('false' as const) }),
  };
}

/** The page's address for a view; `parseDiscountsView` reads it back. */
export function discountsHref(view: DiscountsView): string {
  const query = new URLSearchParams({ ...view }).toString();
  return query === '' ? '/discounts' : `/discounts?${query}`;
}
