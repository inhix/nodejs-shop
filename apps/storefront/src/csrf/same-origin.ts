const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** A state-changing request from another site (or with no `Origin`); answer it with 403. */
export class CrossOriginRequestError extends Error {
  readonly status = 403;

  constructor() {
    super('Cross-origin request refused');
    this.name = 'CrossOriginRequestError';
  }
}

/**
 * CSRF check for route handlers that change state (ADR 0012). Server actions need none: Next.js
 * compares `Origin` with the host itself. Mirrors that check (host only, `X-Forwarded-Host`
 * before `Host`; the scheme differs behind a TLS-terminating load balancer), with one
 * difference: a missing `Origin` is refused, not let through. Every browser sends `Origin` on
 * non-GET/HEAD requests, same-origin ones included, so only non-browser clients lack it, and
 * they hold no customer's cookie. A page cannot set `X-Forwarded-Host` on a cross-site request
 * without a CORS preflight, which this app never grants.
 */
export function assertSameOrigin(request: Request): void {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return;
  const origin = request.headers.get('origin');
  // The first X-Forwarded-Host entry, as Next.js reads it; an empty one counts as absent.
  const forwarded = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host =
    forwarded === undefined || forwarded === '' ? request.headers.get('host') : forwarded;
  if (origin === null || host === null || originHost(origin) !== host) {
    throw new CrossOriginRequestError();
  }
}

function originHost(origin: string): string | undefined {
  // `null` (opaque origins: sandboxed frames, some redirects) is not a URL and never matches.
  return URL.canParse(origin) ? new URL(origin).host : undefined;
}
