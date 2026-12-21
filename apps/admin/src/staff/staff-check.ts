import type { CurrentUser, Role } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';

/** The roles that may use the admin app. The API still decides each call (403 `forbidden`). */
const STAFF_ROLES: ReadonlySet<Role> = new Set(['staff', 'admin']);

export function isStaffRole(role: Role): boolean {
  return STAFF_ROLES.has(role);
}

/** Who `GET /me` says is signed in, as the admin pages branch on it. */
export type StaffCheck =
  | { readonly kind: 'staff'; readonly user: CurrentUser }
  /** Signed in, but a customer: the "no access" page. */
  | { readonly kind: 'not-staff' }
  /** No session the API accepts (ended, revoked): the login page says the session ended. */
  | { readonly kind: 'signed-out' }
  /** The API could not answer; nothing is shown until it can. */
  | { readonly kind: 'unavailable' };

export function staffCheck(loaded: Loaded<CurrentUser>): StaffCheck {
  if (loaded.ok) {
    return isStaffRole(loaded.data.role)
      ? { kind: 'staff', user: loaded.data }
      : { kind: 'not-staff' };
  }
  return loaded.error.status === 401 ? { kind: 'signed-out' } : { kind: 'unavailable' };
}
