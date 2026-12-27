import type { Category } from '@shop/contracts';

import type { SellerDetails } from '../legal/legal-text';

/** One step of a breadcrumb trail; `path` is the page's unprefixed path. */
export interface Crumb {
  readonly name: string;
  readonly path: `/${string}`;
}

/**
 * The categories from the top level down to `slug` (#338), following `parentId`. Empty when
 * the slug is unknown; a parent missing from the list ends the trail there, and a loop in the
 * data cannot hang it.
 */
export function categoryTrail(categories: readonly Category[], slug: string): Category[] {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const trail: Category[] = [];
  let current = categories.find((category) => category.slug === slug);
  while (current !== undefined && !trail.includes(current)) {
    trail.unshift(current);
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return trail;
}

/** schema.org BreadcrumbList for a trail of absolute addresses (Google's breadcrumb results). */
export function breadcrumbList(items: readonly { name: string; url: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

/**
 * schema.org Organization for the home page (#340): the shop's name, the seller's as its legal
 * name (#666), the shop's address, whichever contacts are set
 * and its social media pages (#685).
 */
export function organizationData(
  seller: SellerDetails,
  shopName: string,
  logoUrl?: string,
  socialPages: readonly string[] = [],
) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: shopName,
    ...(seller.sellerName === undefined ? {} : { legalName: seller.sellerName }),
    url: seller.shopUrl,
    ...(logoUrl === undefined ? {} : { logo: logoUrl }),
    ...(seller.sellerEmail === undefined ? {} : { email: seller.sellerEmail }),
    ...(seller.sellerPhone === undefined ? {} : { telephone: seller.sellerPhone }),
    ...(seller.sellerAddress === undefined ? {} : { address: seller.sellerAddress }),
    ...(socialPages.length === 0 ? {} : { sameAs: socialPages }),
  };
}

/** schema.org WebSite for the home page (#666): the name Google shows above the shop's results. */
export function websiteData(shopName: string, shopUrl: string) {
  return { '@context': 'https://schema.org', '@type': 'WebSite', name: shopName, url: shopUrl };
}
