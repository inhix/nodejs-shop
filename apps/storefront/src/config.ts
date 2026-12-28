// A build error if a client component imports this file: its values must not reach the browser (#147).
import 'server-only';
import { isAbsolute } from 'node:path';

import { z } from 'zod';

import { errorReportSettings } from '@shop/error-reports';

/** LiqPay's checkout, where its payment form is posted (docs/vendor/liqpay). */
export const LIQPAY_CHECKOUT_ORIGIN = 'https://www.liqpay.ua';

/** Server-only settings. Never prefix these with NEXT_PUBLIC_: they must not reach the browser. */
/** A seller detail or the shop's description: trimmed text, at most a line or two; empty counts as unset. */
const sellerField = z
  .string()
  .trim()
  .max(300)
  .optional()
  .transform((value) => (value === '' ? undefined : value));

const blankAsUnset = (value: unknown) => (value === '' ? undefined : value);

/** The shop's name: one short line (it stands in the header and in every page's title). */
const shopNameField = z
  .string()
  .trim()
  .max(40)
  .regex(/^\P{Cc}*$/u)
  .optional()
  .transform((value) => (value === '' ? undefined : value));

export const SELLER_SETTINGS = [
  'SELLER_NAME',
  'SELLER_TAX_ID',
  'SELLER_ADDRESS',
  'SELLER_PHONE',
  'SELLER_EMAIL',
  'SELLER_HOURS',
] as const;

export const configSchema = z
  .object({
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
     * What the worker proves itself with when it says that staff changed the catalog (#643): the
     * same value there. Unset, changes show within five minutes.
     */
    STOREFRONT_REFRESH_SECRET: z.string().min(32).optional(),
    ...errorReportSettings,
    /**
     * Where product images are served from (ADR 0015): the same value the API has. Pages may
     * load images from its origin (ADR 0027), and find the images of texts under it (ADR 0044).
     */
    ASSETS_BASE_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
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
    /**
     * The shop's own name, and what search engines show under its home page (#666): never
     * committed. Unset, the neutral texts of `messages/` are used. The Ukrainian name also stands
     * in for a missing one; an unset description falls back in its own language.
     */
    SHOP_NAME_UK: shopNameField,
    SHOP_NAME_EN: shopNameField,
    SHOP_NAME_RU: shopNameField,
    SHOP_DESCRIPTION_UK: sellerField,
    SHOP_DESCRIPTION_EN: sellerField,
    SHOP_DESCRIPTION_RU: sellerField,
    /**
     * Umami, which counts visits and the steps to an order (#676, ADR 0047): its address as this
     * server reaches it, and the site's ID there. Both or neither; unset, nothing is counted.
     */
    ANALYTICS_URL: z
      .preprocess(blankAsUnset, z.url({ protocol: /^https?$/ }).optional())
      .transform((url) => url?.replace(/\/+$/, '')),
    ANALYTICS_SITE_ID: z.preprocess(blankAsUnset, z.uuid().optional()),
    /**
     * A folder on the server with the shop's own pictures and legal texts (#666, ADR 0045). Read
     * when the shop starts, see `shop-files.ts`. Unset: its name as text, the general texts.
     */
    SHOP_FILES_DIR: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value === '' ? undefined : value))
      .refine((value) => value === undefined || isAbsolute(value), 'Expected an absolute path'),
    /**
     * The seller's details on the legal pages and in the shop's structured data (#340): never
     * committed. Optional while the shop is not indexable (a placeholder shows instead), required
     * once it is, so the live shop cannot start without them.
     */
    SELLER_NAME: sellerField,
    SELLER_TAX_ID: sellerField,
    SELLER_ADDRESS: sellerField,
    SELLER_PHONE: sellerField,
    SELLER_EMAIL: z.preprocess((value) => (value === '' ? undefined : value), z.email().optional()),
    SELLER_HOURS: sellerField,
  })
  .superRefine((config, context) => {
    // Ukrainian is the default language: its pages must not keep the neutral name.
    const translated = config.SHOP_NAME_EN ?? config.SHOP_NAME_RU;
    if (translated !== undefined && config.SHOP_NAME_UK === undefined) {
      context.addIssue({ code: 'custom', path: ['SHOP_NAME_UK'], message: 'Needed too' });
    }
    if ((config.ANALYTICS_URL === undefined) !== (config.ANALYTICS_SITE_ID === undefined)) {
      const missing = config.ANALYTICS_URL === undefined ? 'ANALYTICS_URL' : 'ANALYTICS_SITE_ID';
      context.addIssue({ code: 'custom', path: [missing], message: 'Needed too' });
    }
    if (!config.STOREFRONT_INDEXABLE) return;
    // The live shop: photos over http would not load on its https pages.
    if (!config.ASSETS_BASE_URL.startsWith('https://')) {
      context.addIssue({ code: 'custom', path: ['ASSETS_BASE_URL'], message: 'Needs https' });
    }
    for (const name of SELLER_SETTINGS) {
      if (config[name] === undefined) {
        context.addIssue({ code: 'custom', path: [name], message: 'Required when indexable' });
      }
    }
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
