/**
 * The admin's Content-Security-Policy (#128, F4): a static policy, as in the Next.js guide
 * ("Without Nonces"). No page may frame this app (clickjacking), scripts and styles come from this
 * origin, and nothing loads plugins or posts forms elsewhere. Next's own inline scripts need
 * 'unsafe-inline' without nonces. Development adds 'unsafe-eval' for fast refresh and drops the
 * upgrade to https, which would break http://127.0.0.1.
 *
 * Imported by `next.config.ts` as well as the proxy, so it must stay free of server-only and
 * Next.js runtime imports.
 */
export interface ContentSecurityPolicyOptions {
  development: boolean;
  /** Where images are shown from (ADR 0015), as `URL.origin` gives it; never a path or wildcard. */
  mediaOrigin?: string;
  /** Where the browser sends image files (ADR 0015), an origin too. */
  uploadOrigin?: string;
}

export function contentSecurityPolicy({
  development,
  mediaOrigin,
  uploadOrigin,
}: ContentSecurityPolicyOptions): string {
  const allow = (directive: string, ...sources: (string | undefined)[]) =>
    [directive, ...sources.filter((source) => source !== undefined)].join(' ');
  return [
    "default-src 'self'",
    allow('script-src', "'self'", "'unsafe-inline'", development ? "'unsafe-eval'" : undefined),
    "style-src 'self' 'unsafe-inline'",
    allow('img-src', "'self'", 'blob:', 'data:', mediaOrigin),
    allow('connect-src', "'self'", uploadOrigin),
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(development ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
}
