// A build error if a client component imports this file: its values must not reach the browser (#147).
import 'server-only';
import { z } from 'zod';

import { errorReportSettings } from '@shop/error-reports';

/** Server-only settings. Never prefix these with NEXT_PUBLIC_: they must not reach the browser. */
export const configSchema = z.object({
  API_URL: z.url({ protocol: /^https?$/ }),
  /**
   * Where images are served from (ADR 0015): the same value the API has. Pages may
   * load images from its origin (ADR 0027), and find the images of texts under it (ADR 0044).
   */
  ASSETS_BASE_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
  /**
   * Where the browser sends image files, when that is not where they are served from: in AWS the
   * bucket's own address, while CloudFront serves the images.
   */
  IMAGE_UPLOAD_URL: z.url({ protocol: /^https?$/ }).optional(),
  ...errorReportSettings,
});

export type AdminConfig = z.infer<typeof configSchema>;

/** Thrown when the environment is invalid. Lists variable names and reasons, never values. */
export class ConfigValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'ConfigValidationError';
  }
}

export function parseConfig(env: Readonly<Record<string, string | undefined>>): AdminConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    // Only the variable name and issue code: Zod messages can echo the received value.
    throw new ConfigValidationError(
      result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`),
    );
  }
  return result.data;
}

let config: AdminConfig | undefined;

/** The validated config, parsed once per server process. */
export function getConfig(): AdminConfig {
  config ??= parseConfig(process.env);
  return config;
}

/** The origins the browser shows images from and sends image files to. */
export function imageOrigins({
  ASSETS_BASE_URL,
  IMAGE_UPLOAD_URL = ASSETS_BASE_URL,
}: Pick<AdminConfig, 'ASSETS_BASE_URL' | 'IMAGE_UPLOAD_URL'>) {
  return {
    mediaOrigin: new URL(ASSETS_BASE_URL).origin,
    uploadOrigin: new URL(IMAGE_UPLOAD_URL).origin,
  };
}
