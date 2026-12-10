import { CARD_PAYMENT_PROVIDERS } from '@shop/contracts';
import type { CardPaymentProvider } from '@shop/contracts';
import { z } from 'zod';

const proxyAddressSchema = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

/**
 * Which proxies may set `X-Forwarded-For` (ADR 0014): a hop count (`1`) or a comma-separated
 * list of addresses and CIDR ranges (`10.0.0.0/16`). Unset: none, so the client IP is the
 * TCP peer and a forged header is ignored. "Trust everyone" is not accepted on purpose.
 */
export const trustProxySchema = z
  .string()
  .trim()
  .transform((value, context): number | string[] => {
    if (/^\d+$/.test(value)) return Number(value);
    const entries = value.split(',').map((entry) => entry.trim());
    for (const entry of entries) {
      if (!proxyAddressSchema.safeParse(entry).success) {
        context.addIssue({ code: 'custom', message: 'Expected a hop count or IPs/CIDR ranges' });
        return z.NEVER;
      }
    }
    return entries;
  });

export const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Required, no defaults: a missing connection string must stop the app at boot.
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  // Scalar API reference at /docs. Unset: on in development only (see appConfigSchema).
  API_DOCS_ENABLED: z.stringbool({ truthy: ['true', '1'], falsy: ['false', '0'] }).optional(),
  TRUST_PROXY: trustProxySchema.optional(),
  // Object storage for product images (ADR 0015): S3 in AWS, SeaweedFS locally.
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  S3_REGION: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
  // The local emulator's address. Unset in AWS, where the SDK finds S3 itself.
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  // Local keys for the emulator. Unset in AWS, where the ECS task role signs requests.
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  // Where customers load images from: CloudFront in AWS. An image's URL is this plus its key.
  ASSETS_BASE_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
  // Card payments (ADR 0019, #169). The providers customers may choose, comma-separated, e.g.
  // `monobank`; unset or empty: card payments are off. Each enabled provider needs its
  // credentials, and card payments need both URLs (checked below).
  CARD_PAYMENT_PROVIDERS: z
    .string()
    .default('')
    .transform((value, context): CardPaymentProvider[] => {
      const names = value
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '');
      const parsed = z.array(z.enum(CARD_PAYMENT_PROVIDERS)).safeParse(names);
      if (!parsed.success) {
        context.addIssue({ code: 'custom', message: 'Unknown payment provider' });
        return z.NEVER;
      }
      return [...new Set(parsed.data)];
    }),
  // monobank acquiring: a merchant (or test) token from api.monobank.ua. Never logged.
  MONOBANK_TOKEN: z.string().min(1).optional(),
  // Tests point this at a fake server; production keeps the default.
  MONOBANK_API_URL: z
    .url({ protocol: /^https?$/ })
    .default('https://api.monobank.ua')
    .transform((url) => url.replace(/\/+$/, '')),
  // LiqPay: the shop's key pair from its LiqPay company (test keys start with sandbox_). The
  // private key signs every payment and callback: never logged, never sent to a browser.
  LIQPAY_PUBLIC_KEY: z.string().min(1).optional(),
  LIQPAY_PRIVATE_KEY: z.string().min(1).optional(),
  // Tests point this at a fake server; production keeps the default.
  LIQPAY_API_URL: z
    .url({ protocol: /^https?$/ })
    .default('https://www.liqpay.ua')
    .transform((url) => url.replace(/\/+$/, '')),
  // Where providers send webhooks: this API's public address, e.g. https://api.example.ua.
  PUBLIC_API_URL: z
    .url({ protocol: /^https?$/ })
    .transform((url) => url.replace(/\/+$/, ''))
    .optional(),
  // Where a customer returns after paying: the storefront's public address.
  STOREFRONT_URL: z
    .url({ protocol: /^https?$/ })
    .transform((url) => url.replace(/\/+$/, ''))
    .optional(),
});

/** The validated environment, with defaults that depend on other variables resolved. */
export const appConfigSchema = configSchema
  .refine(
    (config) =>
      (config.S3_ACCESS_KEY_ID === undefined) === (config.S3_SECRET_ACCESS_KEY === undefined),
    { path: ['S3_SECRET_ACCESS_KEY'], message: 'Set both S3 keys or neither' },
  )
  .refine(
    (config) => config.CARD_PAYMENT_PROVIDERS.length === 0 || config.PUBLIC_API_URL !== undefined,
    { path: ['PUBLIC_API_URL'], message: 'Card payments need PUBLIC_API_URL for webhooks' },
  )
  .refine(
    (config) => config.CARD_PAYMENT_PROVIDERS.length === 0 || config.STOREFRONT_URL !== undefined,
    { path: ['STOREFRONT_URL'], message: 'Card payments need STOREFRONT_URL to return to' },
  )
  .refine(
    (config) =>
      !config.CARD_PAYMENT_PROVIDERS.includes('monobank') || config.MONOBANK_TOKEN !== undefined,
    { path: ['MONOBANK_TOKEN'], message: 'monobank is enabled but has no token' },
  )
  .refine(
    (config) =>
      !config.CARD_PAYMENT_PROVIDERS.includes('liqpay') ||
      (config.LIQPAY_PUBLIC_KEY !== undefined && config.LIQPAY_PRIVATE_KEY !== undefined),
    { path: ['LIQPAY_PRIVATE_KEY'], message: 'liqpay is enabled but lacks its key pair' },
  )
  .transform((config) => ({
    ...config,
    API_DOCS_ENABLED: config.API_DOCS_ENABLED ?? config.NODE_ENV === 'development',
  }));

export type AppConfig = z.infer<typeof appConfigSchema>;

/** The migration runner talks to Postgres only, so it does not require the rest. */
export const migrationConfigSchema = configSchema.pick({ DATABASE_URL: true, LOG_LEVEL: true });

export type MigrationConfig = z.infer<typeof migrationConfigSchema>;

/** Thrown when the environment is invalid. Lists variable names and reasons, never values. */
export class ConfigValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'ConfigValidationError';
  }
}

type Env = Readonly<Record<string, string | undefined>>;

export function parseConfig(env: Env): AppConfig {
  return parseEnv(appConfigSchema, env);
}

export function parseMigrationConfig(env: Env): MigrationConfig {
  return parseEnv(migrationConfigSchema, env);
}

function parseEnv<T extends z.ZodType>(schema: T, env: Env): z.infer<T> {
  const result = schema.safeParse(env);
  if (!result.success) {
    // Only the variable name and issue code: Zod messages can echo the received value.
    throw new ConfigValidationError(
      result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`),
    );
  }
  return result.data;
}
