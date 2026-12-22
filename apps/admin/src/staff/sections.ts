/** The sidebar's sections, in order: the keys under `Shell` in the messages and their paths. */
export const SECTIONS = [
  { key: 'overview', href: '/', ready: true },
  { key: 'orders', href: '/orders', ready: false },
  { key: 'products', href: '/products', ready: false },
  { key: 'categories', href: '/categories', ready: false },
  { key: 'waybills', href: '/waybills', ready: false },
  { key: 'users', href: '/users', ready: false },
] as const;

export type Section = (typeof SECTIONS)[number];

/**
 * A section whose page comes in a later step of Phase 6 (#323): its link is shown, marked
 * "незабаром", and `app/(staff)/[section]/page.tsx` says so. A step that builds the page adds
 * its own route, which takes precedence, and sets `ready`.
 */
export function upcomingSection(slug: string): Section | undefined {
  return SECTIONS.find((section) => !section.ready && section.href === `/${slug}`);
}
