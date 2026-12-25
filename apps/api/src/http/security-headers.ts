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

/**
 * The same headers for the errors Fastify answers itself, before any hook runs, so helmet never
 * sees them (a malformed URL, #427 O9). Written out because the plugin offers no way to ask for
 * them; `security-headers.spec.ts` compares them with the ones helmet sets on other answers.
 */
export const FRAMEWORK_ERROR_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy':
    "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'origin-agent-cluster': '?1',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-dns-prefetch-control': 'off',
  'x-download-options': 'noopen',
  'x-frame-options': 'DENY',
  'x-permitted-cross-domain-policies': 'none',
  'x-xss-protection': '0',
};
