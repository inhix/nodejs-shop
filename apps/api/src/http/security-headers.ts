import type { FastifyHelmetOptions } from '@fastify/helmet';

/**
 * Security headers on every response, set by `@fastify/helmet`.
 *
 * The API answers JSON to the storefront and admin servers (ADR 0008), never pages a browser
 * renders, so its Content-Security-Policy allows nothing at all: a response opened in a browser
 * by mistake runs no script, loads nothing and cannot be framed. The only HTML the API serves is
 * the API reference at /docs, which sets its own policy (see `api-docs.ts`).
 *
 * Helmet's other defaults stay: nosniff, HSTS, `Referrer-Policy: no-referrer`, same-origin
 * opener and resource policies. Framing is denied outright, not only allowed from the same
 * origin, since nothing frames the API.
 */
export const SECURITY_HEADERS: FastifyHelmetOptions = {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
  frameguard: { action: 'deny' },
};
