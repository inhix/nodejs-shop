import type { Role } from '@shop/contracts';

/**
 * Permissions, `<resource>:<action>` (ADR 0013). Each PR adds the ones its routes check, and
 * decides which roles get them; nothing is listed before a route uses it (#66).
 */
export const PERMISSIONS = [
  /** List and view users in the admin app. */
  'users:read',
  /** Change roles and sign users out. */
  'users:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Which role may do what. `admin` has every permission; guards never check roles. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  customer: [],
  staff: [],
  admin: PERMISSIONS,
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
