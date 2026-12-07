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
  /** See the catalog as staff do: categories, and products in every status (draft, archived). */
  'catalog:read',
  /** Create, edit and delete categories, products, variants and product images. */
  'catalog:write',
  /** See stock levels. */
  'inventory:read',
  /** Change stock levels (counts, deliveries, write-offs). */
  'inventory:write',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Which role may do what. `admin` has every permission; guards never check roles. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  customer: [],
  // Running the catalog is staff's daily work; managing users stays with admins (#72).
  staff: ['catalog:read', 'catalog:write', 'inventory:read', 'inventory:write'],
  admin: PERMISSIONS,
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
