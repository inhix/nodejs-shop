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
});

/** The validated environment, with defaults that depend on other variables resolved. */
export const appConfigSchema = configSchema
  .refine(
    (config) =>
      (config.S3_ACCESS_KEY_ID === undefined) === (config.S3_SECRET_ACCESS_KEY === undefined),
    { path: ['S3_SECRET_ACCESS_KEY'], message: 'Set both S3 keys or neither' },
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
