/**
 * The header's main sections (#349, decision 2): only pages that exist. Printing and samples
 * join when those features are built (#344). `label` is a message key.
 */
const NAV_ITEMS = [
  { href: '/catalog', label: 'Catalog.title' },
  { href: '/delivery-payment', label: 'Legal.titles.delivery-payment' },
] as const;

/** Next to the catalog, only while something is on sale (#752). */
const SALE_ITEM = { href: '/sale', label: 'Catalog.saleTitle' } as const;

export function navItems(onSale: boolean) {
  const [catalog, ...others] = NAV_ITEMS;
  return onSale ? [catalog, SALE_ITEM, ...others] : NAV_ITEMS;
}
