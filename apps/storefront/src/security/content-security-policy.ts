/**
 * The storefront's Content-Security-Policy (#128, F4; ADR 0027). A static policy, as in the
 * Next.js guide ("Without Nonces"): no page may frame this app (clickjacking), scripts and
 * styles come from this origin, and nothing loads plugins or posts forms elsewhere, except to a payment provider's checkout on pages. Next's own
 * inline scripts need 'unsafe-inline' without nonces; revisit with nonces when a third-party
 * script (the payment widget) arrives. Development adds 'unsafe-eval' for fast refresh and drops
 * the upgrade to https, which would break http://127.0.0.1.
 *
 * Imported by `next.config.ts` as well as the proxy, so it must stay free of server-only and
 * Next.js runtime imports.
 */
export interface ContentSecurityPolicyOptions {
  development: boolean;
  /**
   * Origins images may also come from: the media origin (ADR 0015) on pages. Each is an
   * origin as `URL.origin` gives it (`https://media.example.com`), never a path or wildcard.
   */
  imageOrigins?: readonly string[];
  /** Origins forms may also be posted to: a payment provider's checkout on pages (#328). */
  formActionOrigins?: readonly string[];
}

export function contentSecurityPolicy({
  development,
  imageOrigins = [],
  formActionOrigins = [],
}: ContentSecurityPolicyOptions): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    ['img-src', "'self'", 'blob:', 'data:', ...imageOrigins].join(' '),
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    ['form-action', "'self'", ...formActionOrigins].join(' '),
    "frame-ancestors 'none'",
    ...(development ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
}
