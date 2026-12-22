import { isIP } from 'node:net';

export const FORWARDED_FOR_HEADER = 'x-forwarded-for';

/** More hops than any real path to the API has; the rest is client-written noise. */
const MAX_HOPS = 10;

export const USER_AGENT_HEADER = 'user-agent';

/**
 * The `X-Forwarded-For` a Next.js server sends with its API calls, so the API's per-IP limits
 * count the browser rather than the Next.js server (ADR 0024, #136).
 *
 * `incoming` is the browser's request as Next.js received it: the load balancer appended the
 * browser's address, and Next.js keeps that header (or sets the peer address when there is
 * none). The chain is passed on as it is; only the API decides, from `TRUST_PROXY`, which
 * entries to believe. Entries a client wrote are on the left and may be anything, so only the
 * rightmost run of valid IP addresses is kept, at most `MAX_HOPS` of them.
 */
export function clientIpHeaders(incoming: Pick<Headers, 'get'>): Record<string, string> {
  const entries = (incoming.get(FORWARDED_FOR_HEADER) ?? '').split(',').map((e) => e.trim());
  const kept: string[] = [];
  for (const entry of entries.reverse()) {
    if (kept.length === MAX_HOPS || isIP(entry) === 0) break;
    kept.unshift(entry);
  }
  return kept.length === 0 ? {} : { [FORWARDED_FOR_HEADER]: kept.join(', ') };
}

/**
 * The headers a Next.js server sends on with its API calls: the browser's IP chain, as above,
 * and its `User-Agent`. The API records the User-Agent with a new session, and the account's
 * device list names the device from it (#336); without this every session would be "node". It
 * is only shown to the account's owner, never trusted, and the API caps its length.
 */
export function clientHeaders(incoming: Pick<Headers, 'get'>): Record<string, string> {
  const userAgent = incoming.get(USER_AGENT_HEADER);
  return {
    ...clientIpHeaders(incoming),
    ...(userAgent === null || userAgent === '' ? {} : { [USER_AGENT_HEADER]: userAgent }),
  };
}
