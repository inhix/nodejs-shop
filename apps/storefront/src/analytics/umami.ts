import 'server-only';
import { isIP } from 'node:net';

import { getConfig } from '../config';
import { countedPage, referringSite } from './visit';
import type { VisitReport } from './visit';

/**
 * The steps to an order as Umami's reports show them (#676), so in the staff's language. A report
 * finds a step by this name: renaming one starts it from zero.
 */
export const STEP_NAMES = {
  product: 'Відкрили товар',
  cart: 'Додали в кошик',
  checkout: 'Почали оформлення',
  order: 'Замовили',
} as const;

export type Step = keyof typeof STEP_NAMES;

/** The page each step belongs to in the reports. */
const STEP_PAGES: Record<Step, string> = {
  product: '/product',
  cart: '/cart',
  checkout: '/checkout',
  order: '/orders',
};

const TIMEOUT_MS = 3_000;
/** A slow Umami must not collect requests in the shop's memory: what is above this is not counted. */
const MAX_AT_ONCE = 50;
const WARN_EVERY_MS = 60_000;

let sending = 0;
let warnedAt = -Infinity;

export function analyticsOn(): boolean {
  return getConfig().ANALYTICS_URL !== undefined;
}

export function sendPage(
  { path, referrer, campaign }: Extract<VisitReport, { kind: 'page' }>,
  visitor: Pick<Headers, 'get'>,
): Promise<void> {
  const page = countedPage(path);
  if (page === undefined) return Promise.resolve();
  const marks = new URLSearchParams(
    Object.entries(campaign ?? {}).filter((entry): entry is [string, string] => Boolean(entry[1])),
  ).toString();
  // An order is opened from its email or on the way back from the bank: neither brought the visitor.
  const site =
    referrer === undefined || page.endsWith('/orders')
      ? undefined
      : referringSite(referrer, getConfig().STOREFRONT_URL);
  return send(
    { url: marks === '' ? page : `${page}?${marks}`, ...(site && { referrer: site }) },
    visitor,
  );
}

export function sendStep(step: Step, visitor: Pick<Headers, 'get'>): Promise<void> {
  return send({ url: STEP_PAGES[step], name: STEP_NAMES[step] }, visitor);
}

/**
 * One count to Umami (docs/vendor/umami). It knows a visitor again by address and browser, which it
 * turns into a code that changes every month, and keeps neither the address nor a cookie. A count
 * that fails is lost: it must never slow down or break the shop.
 */
async function send(
  payload: { url: string; name?: string; referrer?: string },
  visitor: Pick<Headers, 'get'>,
): Promise<void> {
  const { ANALYTICS_URL, ANALYTICS_SITE_ID, STOREFRONT_URL } = getConfig();
  if (ANALYTICS_URL === undefined || sending >= MAX_AT_ONCE) return;
  const userAgent = visitor.get('user-agent')?.slice(0, 500);
  // Without a browser's name it is a program, and Umami would refuse the count.
  if (!userAgent) return;
  const ip = visitorAddress(visitor);
  sending += 1;
  try {
    const answer = await fetch(`${ANALYTICS_URL}/api/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': userAgent },
      body: JSON.stringify({
        type: 'event',
        payload: {
          website: ANALYTICS_SITE_ID,
          hostname: new URL(STOREFRONT_URL).hostname,
          ...payload,
          userAgent,
          ...(ip && { ip }),
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await answer.body?.cancel();
    if (!answer.ok) warn(`answered ${String(answer.status)}`);
  } catch (error) {
    warn(error instanceof Error ? error.name : 'failed');
  } finally {
    sending -= 1;
  }
}

/**
 * The address the nearest proxy saw: the last entry, the only one a visitor cannot write (ADR 0024).
 * Behind a second proxy this is the first proxy's, and all visitors would count as one.
 */
function visitorAddress(visitor: Pick<Headers, 'get'>): string | undefined {
  const last = visitor.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? '';
  return isIP(last) === 0 ? undefined : last;
}

/** At most once a minute, and without anything about the visitor. */
function warn(reason: string): void {
  if (Date.now() - warnedAt < WARN_EVERY_MS) return;
  warnedAt = Date.now();
  console.warn(`Umami did not take a visit (ANALYTICS_URL): ${reason}`);
}
