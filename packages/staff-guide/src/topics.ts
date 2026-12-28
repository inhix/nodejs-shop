import type { GuideArticle, GuideLanguage } from './article.js';
import { STAFF_GUIDE } from './guide.js';

/** The topics about pages this person can open. */
export function guideFor(role: string, language: GuideLanguage): readonly GuideArticle[] {
  return STAFF_GUIDE[language].filter((article) => role === 'admin' || article.adminOnly !== true);
}

/** The topics about the page at `path`: `/orders/<id>` has those of `/orders`. May be none. */
export function topicsOfPage(
  guide: readonly GuideArticle[],
  path: string,
): readonly GuideArticle[] {
  const help = /^\/help\/([a-z-]+)$/.exec(path)?.[1];
  if (help !== undefined) return guide.filter(({ slug }) => slug === help);
  return guide.filter(({ page }) => path === page || (page !== '/' && path.startsWith(`${page}/`)));
}
