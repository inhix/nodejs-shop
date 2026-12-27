import { slugSchema } from '@shop/contracts';
import { z } from 'zod';

import { LEGAL_PAGES } from '../legal/legal-text';

/**
 * What the browser tells the shop's server (#676). It may only name a page; everything that could
 * say who the visitor is or what they looked for is left out here (ADR 0047).
 */

/** The steps the browser reports: a page that shows a product, and a checkout that can be filled in. */
export const PAGE_STEPS = ['product', 'checkout'] as const;

const shortText = z.string().max(100);

export const visitReportSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('page'),
    path: z.string().max(300),
    /** The address the visitor came from, once per visit; only its site is kept. */
    referrer: z.string().max(2000).optional(),
    /** The marks of an advertising link: `utm_source` and so on. */
    campaign: z
      .strictObject({
        utm_source: shortText.optional(),
        utm_medium: shortText.optional(),
        utm_campaign: shortText.optional(),
      })
      .optional(),
  }),
  z.strictObject({ kind: z.literal('step'), step: z.enum(PAGE_STEPS) }),
]);

export type VisitReport = z.infer<typeof visitReportSchema>;

const SINGLE_PAGES: ReadonlySet<string> = new Set([
  '/',
  '/catalog',
  '/cart',
  '/checkout',
  '/login',
  '/register',
  '/reset-password',
  '/verify-email',
  ...LEGAL_PAGES.map((page) => `/${page}`),
]);

/**
 * The page as it is counted, with its language: `/en/product/linen`, but `/orders` for every order
 * and `/account` for all of the account. `undefined` for an address the shop has no page for.
 */
export function countedPage(path: string): string | undefined {
  const [, language = '', rest = ''] = /^(\/en(?=\/|$))?(.*)$/.exec(path) ?? [];
  const page = rest === '' && language !== '' ? '/' : rest;
  const counted = withoutPersonalParts(page);
  if (counted === undefined) return undefined;
  return counted === '/' && language !== '' ? language : `${language}${counted}`;
}

function withoutPersonalParts(page: string): string | undefined {
  if (SINGLE_PAGES.has(page)) return page;
  if (/^\/account(\/|$)/.test(page)) return '/account';
  if (/^\/orders\/./.test(page)) return '/orders';
  const slug = /^\/(?:catalog|product)\/([^/]+)$/.exec(page)?.[1];
  return slugSchema.safeParse(slug).success ? page : undefined;
}

/** The site a visitor came from, without the page there; `undefined` for the shop itself. */
export function referringSite(referrer: string, shopUrl: string): string | undefined {
  if (!URL.canParse(referrer)) return undefined;
  const { protocol, host, origin } = new URL(referrer);
  if (!/^https?:$/.test(protocol) || host === new URL(shopUrl).host) return undefined;
  return `${origin}/`;
}
