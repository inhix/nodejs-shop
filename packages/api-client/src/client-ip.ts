import { isIP } from 'node:net';

export const FORWARDED_FOR_HEADER = 'x-forwarded-for';

/** More hops than any real path to the API has; the rest is client-written noise. */
const MAX_HOPS = 10;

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
