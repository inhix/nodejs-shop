import type { Role } from '@shop/contracts';

export const PAGE_SIZE = 40;

export const USER_VIEWS = ['staff', 'customers'] as const;

const ROLES_OF = {
  staff: ['staff', 'admin'],
  customers: ['customer'],
} as const satisfies Record<(typeof USER_VIEWS)[number], readonly Role[]>;

/** What the users page shows, as its address says. */
export interface UsersView {
  readonly view: (typeof USER_VIEWS)[number];
  /** Words of the email or the name. */
  readonly q?: string;
  readonly cursor?: string;
}

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

/** Reads the page's address. As on the orders page, what makes no sense is left out. */
export function parseUsersView(params: SearchParams): UsersView {
  const text = (name: string): string | undefined => {
    const value = params[name];
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed === '' ? undefined : trimmed;
  };
  const typed = text('q');
  const cursor = text('cursor');
  return {
    view: text('view') === 'customers' ? 'customers' : 'staff',
    ...(typed !== undefined && typed.length <= 254 && { q: typed }),
    ...(cursor !== undefined && /^[A-Za-z0-9_-]{1,512}$/.test(cursor) && { cursor }),
  };
}

/** `GET /admin/users`' query for the view. */
export function toApiQuery({ view, ...rest }: UsersView) {
  return { limit: PAGE_SIZE, role: ROLES_OF[view].join(','), ...rest };
}

/** The page's address for a view; `parseUsersView` reads it back. */
export function usersHref({ view, ...rest }: UsersView): string {
  const query = new URLSearchParams({ ...(view === 'customers' && { view }), ...rest }).toString();
  return query === '' ? '/users' : `/users?${query}`;
}
