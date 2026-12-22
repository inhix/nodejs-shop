/**
 * The header's main sections (#349, decision 2): only pages that exist. Printing and samples
 * join when those features are built (#344). `label` is a message key.
 */
export const NAV_ITEMS = [
  { href: '/catalog', label: 'Catalog.title' },
  { href: '/delivery-payment', label: 'Legal.titles.delivery-payment' },
] as const;
