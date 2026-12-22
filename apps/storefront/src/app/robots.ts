import type { MetadataRoute } from 'next';

import { getConfig } from '../config';
import { robotsRules } from '../seo/robots-rules';

// Read from the configuration at request time: the build has none (#338).
export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  const { STOREFRONT_URL, STOREFRONT_INDEXABLE } = getConfig();
  return robotsRules(STOREFRONT_URL, STOREFRONT_INDEXABLE);
}
