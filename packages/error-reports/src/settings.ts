import { z } from 'zod';

/** The settings of every program that reports errors; spread into its config schema. */
export const errorReportSettings = {
  /**
   * Where errors are reported: the "DSN" of a Sentry project, or of a compatible tool on one's own
   * server (http is for that). Unset, nothing is sent.
   */
  SENTRY_DSN: z
    .url({ protocol: /^https?$/ })
    .refine((value) => {
      // The check above has failed already, but zod runs this one too.
      if (!URL.canParse(value)) return false;
      const { username, pathname } = new URL(value);
      return /^\w+$/.test(username) && /\/\d+$/.test(pathname);
    }, 'Expected https://<key>@<host>/<project number>')
    .optional(),
  /** What runs, e.g. `v1.4.0`, so that a report says which version has the error. */
  SHOP_VERSION: z
    .string()
    .regex(/^[\w.-]{1,64}$/)
    .optional(),
};

const settingsSchema = z.object(errorReportSettings);
export type ErrorReportSettings = z.infer<typeof settingsSchema>;

/**
 * The settings straight from the environment, for errors before the config is read. A wrong value
 * counts as unset here: the config check reports it.
 */
export function readErrorReportSettings(
  env: Readonly<Record<string, string | undefined>>,
): ErrorReportSettings {
  const result = settingsSchema.safeParse(env);
  return result.success ? result.data : {};
}
