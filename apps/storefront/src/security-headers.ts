/**
 * Browser security headers (#128, F4; Q1). Pure: no config or env reads, so `next.config.ts`
 * and the proxy share it.
 */
export interface SecurityHeader {
  readonly key: string;
  readonly value: string;
}

export interface ContentSecurityPolicyOptions {
  /** The development server: allows eval for fast refresh and plain http. */
  readonly development: boolean;
  /** Where product images live (`ASSETS_BASE_URL`); only its origin is allowed. */
  readonly assetsBaseUrl?: string;
}

/**
 * A policy without nonces, as in the Next.js guide: no page may frame this app (clickjacking),
 * scripts and styles come from this origin, and nothing loads plugins or posts forms elsewhere.
 * Next's own inline scripts need 'unsafe-inline' without nonces; revisit with nonces when a
 * third-party script (the payment widget) arrives. Images may also come from the assets origin
 * (CloudFront in AWS, SeaweedFS locally); a CSP source is an origin, and a path in it would
 * match only that path. Development adds 'unsafe-eval' and drops the upgrade to https, which
 * would break http://127.0.0.1.
 */
export function contentSecurityPolicy({
  development,
  assetsBaseUrl,
}: ContentSecurityPolicyOptions): string {
  const images = ["'self'", 'blob:', 'data:'];
  if (assetsBaseUrl !== undefined) images.push(new URL(assetsBaseUrl).origin);
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${images.join(' ')}`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(development ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
}

/**
 * Every header, for `next.config.ts`. Without `assetsBaseUrl` the CSP is the safe default for
 * the responses the proxy does not see (Next's files, health checks); the proxy replaces it on
 * pages with one that allows the assets origin.
 */
export function securityHeaders(options: ContentSecurityPolicyOptions): SecurityHeader[] {
  return [
    { key: 'Content-Security-Policy', value: contentSecurityPolicy(options) },
    // Two years, the usual value; browsers ignore it over plain http.
    { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    // For browsers without frame-ancestors.
    { key: 'X-Frame-Options', value: 'DENY' },
  ];
}
