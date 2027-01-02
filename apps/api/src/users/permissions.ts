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
  /** List and view orders with the customer's contact details and payments (#247). */
  'orders:read',
  /** Act on orders: start fulfilment, cancel (#247). */
  'orders:write',
  /** See, create, edit and retire discount codes (#271). */
  'discounts:write',
  /** See what the shop sells for: today's sales and the reports (#493). Administrators only. */
  'reports:read',
  /** Change what the whole shop shows: social media and messenger links (#685). Administrators only. */
  'settings:write',
  /** See what customers sent, take it and finish it (#820). */
  'support:write',
  /** Ask the helper in the admin panel (#549). Each question costs money. */
  'assistant:use',
  /** Send requests to the developer through the helper (#549). Administrators only. */
  'requests:send',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Which role may do what. `admin` has every permission; guards never check roles. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  customer: [],
  // Running the catalog and the orders is staff's daily work; managing users stays with admins
  // (#72, #247).
  staff: [
    'catalog:read',
    'catalog:write',
    'inventory:read',
    'inventory:write',
    'orders:read',
    'orders:write',
    // Running promotions is part of running the shop (#271, decision 7).
    'discounts:write',
    // Everybody who works in the shop answers its customers (#620, Q4).
    'support:write',
    'assistant:use',
  ],
  admin: PERMISSIONS,
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
