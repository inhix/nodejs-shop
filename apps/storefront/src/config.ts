// A build error if a client component imports this file: its values must not reach the browser (#147).
import 'server-only';
import { z } from 'zod';

/** Server-only settings. Never prefix these with NEXT_PUBLIC_: they must not reach the browser. */
export const configSchema = z.object({
  API_URL: z.url({ protocol: /^https?$/ }),
  /**
   * Where product images are served from (ADR 0015): the same value the API has. Only its
   * origin is used, to let pages load images from it (ADR 0027).
   */
  ASSETS_BASE_URL: z.url({ protocol: /^https?$/ }),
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
