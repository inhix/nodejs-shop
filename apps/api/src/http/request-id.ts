import { randomUUID } from 'node:crypto';
import { BlockList, isIPv6 } from 'node:net';

import type { AppConfig } from '../config/config.js';
import { REQUEST_ID_PATTERN, TRACEPARENT_PATTERN } from '../platform/trace-context.js';

export const REQUEST_ID_HEADER = 'x-request-id';
export const TRACEPARENT_HEADER = 'traceparent';

/**
 * Reuses a well-formed incoming request ID when it comes from a trusted proxy (`fromProxy`),
 * so a request keeps one ID from the load balancer through the API. Otherwise the API makes
 * its own: a client choosing its ID could reuse another request's and blur an audit trail
 * (#100).
 */
export function resolveRequestId(
  header: string | string[] | undefined,
  fromProxy: boolean,
): string {
  const value = Array.isArray(header) ? header[0] : header;
  return fromProxy && value !== undefined && REQUEST_ID_PATTERN.test(value) ? value : randomUUID();
}

/**
 * The W3C `traceparent` a request arrived with, under the same rule as its ID: only from a
 * trusted proxy, and only when well formed (version 00); otherwise undefined. A client choosing
 * it could tie its requests to someone else's trace.
 */
export function resolveTraceparent(
  header: string | string[] | undefined,
  fromProxy: boolean,
): string | undefined {
  // The spec allows one `traceparent`; with several, none is trusted.
  if (!fromProxy || typeof header !== 'string') return undefined;
  return TRACEPARENT_PATTERN.test(header) ? header : undefined;
}

/**
 * Whether a connection's peer is one of the proxies `TRUST_PROXY` names (ADR 0014). With a
 * hop count every peer is the nearest proxy; unset, no peer is.
 */
export function isTrustedProxy(
  setting: AppConfig['TRUST_PROXY'],
): (peer: string | undefined) => boolean {
  if (setting === undefined) return () => false;
  if (typeof setting === 'number') return () => setting > 0;
  const trusted = new BlockList();
  for (const entry of setting) {
    const [address = '', prefix] = entry.split('/');
    const family = isIPv6(address) ? 'ipv6' : 'ipv4';
    if (prefix === undefined) trusted.addAddress(address, family);
    else trusted.addSubnet(address, Number(prefix), family);
  }
  return (peer) => {
    if (peer === undefined) return false;
    // An IPv4 peer on a dual-stack socket arrives as ::ffff:a.b.c.d.
    const address = peer.startsWith('::ffff:') && peer.includes('.') ? peer.slice(7) : peer;
    return trusted.check(address, isIPv6(address) ? 'ipv6' : 'ipv4');
  };
}
