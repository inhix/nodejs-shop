import type { Role } from '@shop/contracts';

/** The sidebar's sections, in order: the keys under `Shell` in the messages and their paths. */
const SECTIONS = [
  { key: 'overview', href: '/' },
  { key: 'attention', href: '/attention' },
  { key: 'requests', href: '/requests' },
  { key: 'orders', href: '/orders' },
  { key: 'products', href: '/products' },
  { key: 'categories', href: '/categories' },
  { key: 'waybills', href: '/waybills' },
  { key: 'discounts', href: '/discounts' },
  { key: 'searches', href: '/searches' },
  { key: 'reports', href: '/reports', adminOnly: true },
  { key: 'users', href: '/users', adminOnly: true },
  { key: 'pages', href: '/pages', adminOnly: true },
  { key: 'settings', href: '/settings', adminOnly: true },
  { key: 'help', href: '/help' },
] as const;

/** The sections a role can use. Only a tidy sidebar: the API decides each call. */
export function sectionsFor(role: Role) {
  return SECTIONS.filter((section) => role === 'admin' || !('adminOnly' in section));
}
