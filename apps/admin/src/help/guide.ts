import type { Role } from '@shop/contracts';
import { STAFF_GUIDE } from '@shop/staff-guide';
import type { GuideArticle } from '@shop/staff-guide';

/** The topics about pages this person can open. */
export function guideFor(role: Role): readonly GuideArticle[] {
  return STAFF_GUIDE.filter((article) => role === 'admin' || article.adminOnly !== true);
}
