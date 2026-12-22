// A build error if a client component imports this file: its values must not reach the browser (#147).
import 'server-only';
import { z } from 'zod';

/** LiqPay's checkout, where its payment form is posted (docs/vendor/liqpay). */
export const LIQPAY_CHECKOUT_ORIGIN = 'https://www.liqpay.ua';

/** Server-only settings. Never prefix these with NEXT_PUBLIC_: they must not reach the browser. */
export const configSchema = z.object({
  API_URL: z.url({ protocol: /^https?$/ }),
  /**
   * The shop's public address (#338), the same value the API's `STOREFRONT_URL` has: canonical
   * addresses, language alternates, the sitemap and `robots.txt` are absolute. Never taken from
   * a request's `Host`, which a client chooses. Kept as an origin, without a trailing slash.
   */
  STOREFRONT_URL: z
    .url({ protocol: /^https?$/ })
    .refine((value) => new URL(value).pathname === '/', 'Expected an origin, without a path')
    .transform((value) => new URL(value).origin),
  /**
   * Whether search engines may index the shop (#338, decision 5). Off unless `true`: local
   * development and the demo stay out of search results; production switches it on.
   */
  STOREFRONT_INDEXABLE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Where product images are served from (ADR 0015): the same value the API has. Only its
   * origin is used, to let pages load images from it (ADR 0027).
   */
  ASSETS_BASE_URL: z.url({ protocol: /^https?$/ }),
  /**
   * Origins a payment form may be posted to (#328): LiqPay's checkout takes a posted form, and
   * the pages' `form-action` must allow its origin. Comma-separated; LiqPay's own by default.
   * Locally, with the fake providers (`pnpm --filter @shop/api fake:payments`), add theirs.
   */
  PAYMENT_FORM_ORIGINS: z
    .string()
    .default(LIQPAY_CHECKOUT_ORIGIN)
    .transform((value, context) => {
      const origins = value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '');
      for (const origin of origins) {
        const parsed = z.url({ protocol: /^https?$/ }).safeParse(origin);
        // A bare origin: no path, no wildcard (URL parsing would take `*` as part of a host).
        if (!parsed.success || origin.includes('*') || new URL(origin).origin !== origin) {
          context.addIssue({ code: 'custom', message: 'Expected comma-separated origins' });
          return z.NEVER;
        }
      }
      return origins;
    }),
});

export type StorefrontConfig = z.infer<typeof configSchema>;

/** Thrown when the environment is invalid. Lists variable names and reasons, never values. */
export class ConfigValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'ConfigValidationError';
  }
}

export function parseConfig(env: Readonly<Record<string, string | undefined>>): StorefrontConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    // Only the variable name and issue code: Zod messages can echo the received value.
    throw new ConfigValidationError(
      result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`),
    );
  }
  return result.data;
}

let config: StorefrontConfig | undefined;

/** The validated config, parsed once per server process. */
export function getConfig(): StorefrontConfig {
  config ??= parseConfig(process.env);
  return config;
}

/** The origin images are served from, e.g. `https://media.example.com` (ADR 0027). */
export function mediaOrigin(config: Pick<StorefrontConfig, 'ASSETS_BASE_URL'>): string {
  return new URL(config.ASSETS_BASE_URL).origin;
}
