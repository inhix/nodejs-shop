/** The languages of the admin, so of its guide (ADR 0054). */
export type GuideLanguage = 'uk' | 'ru';

/** The guide's language for an account's: Ukrainian for one the admin is not in. */
export function guideLanguage(language: string): GuideLanguage {
  return language === 'ru' ? 'ru' : 'uk';
}

/** One question staff would ask, and its answer. */
export interface GuideQuestion {
  /** Part of the address (`/help/orders#cancel`): never change it, links keep it. */
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  /** What to do, one press or one check per step. */
  readonly steps?: readonly string[];
  /** What to know before or after. */
  readonly notes?: readonly string[];
}

/**
 * A topic of the guide (#550). Plain sentences, no markup. A name in «…» is the exact text of a
 * button, field, status or page of the admin: the admin's `guide.spec.ts` checks each one.
 */
export interface GuideArticle {
  /** Its address: `/help/<slug>`. */
  readonly slug: string;
  readonly title: string;
  /** The page of the admin it is about. */
  readonly page: string;
  /** For administrators only, as its page is. */
  readonly adminOnly?: true;
  readonly questions: readonly GuideQuestion[];
}
