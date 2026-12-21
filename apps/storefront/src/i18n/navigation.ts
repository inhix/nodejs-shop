import { createNavigation } from 'next-intl/navigation';

import { routing } from './routing';

/**
 * Next.js navigation that adds the locale prefix (`/en/...`) when it is needed. Use these instead
 * of `next/link` and `next/navigation`. `createNavigation` also has `redirect` and `useRouter`:
 * export them when a page needs them.
 */
export const { Link, getPathname, redirect, usePathname, useRouter } = createNavigation(routing);
