// A build error if a client component imports this file: its values must not reach the browser (#147).
import 'server-only';
import { z } from 'zod';

import { errorReportSettings } from '@shop/error-reports';

const blankAsUnset = (value: unknown) => (value === '' ? undefined : value);

/** Server-only settings. Never prefix these with NEXT_PUBLIC_: they must not reach the browser. */
export const configSchema = z
  .object({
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
    /**
     * Umami as an administrator's browser reaches it, and the shop's site there (#676): for the links in
     * "Звіти". Without the address there are none.
     */
    ANALYTICS_PUBLIC_URL: z
      .preprocess(blankAsUnset, z.url({ protocol: /^https?$/ }).optional())
      .transform((url) => url?.replace(/\/+$/, '')),
    ANALYTICS_SITE_ID: z.preprocess(blankAsUnset, z.uuid().optional()),
    ...errorReportSettings,
  })
  .superRefine((config, context) => {
    // Not the other way round: the storefront's settings, often the same file, have the ID too.
    if (config.ANALYTICS_PUBLIC_URL !== undefined && config.ANALYTICS_SITE_ID === undefined) {
      context.addIssue({ code: 'custom', path: ['ANALYTICS_SITE_ID'], message: 'Needed too' });
    }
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

/** The pages of Umami an administrator opens from "Звіти", when it is set up (#676). */
export function analyticsPages({
  ANALYTICS_PUBLIC_URL,
  ANALYTICS_SITE_ID,
}: Pick<AdminConfig, 'ANALYTICS_PUBLIC_URL' | 'ANALYTICS_SITE_ID'>):
  { visits: string; steps: string } | undefined {
  if (ANALYTICS_PUBLIC_URL === undefined || ANALYTICS_SITE_ID === undefined) return undefined;
  const site = `${ANALYTICS_PUBLIC_URL}/websites/${ANALYTICS_SITE_ID}`;
  return { visits: site, steps: `${site}/funnels` };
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
