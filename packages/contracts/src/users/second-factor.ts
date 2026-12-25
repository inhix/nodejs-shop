import { z } from 'zod';

import { PASSWORD_MAX_LENGTH, sessionSchema } from './users.js';

/** How many recovery codes a set-up returns; each works once (ADR 0037). */
export const RECOVERY_CODE_COUNT = 10;

/** Field error code of a wrong, already used or malformed code, in `errors[].code`. */
export const INCORRECT_SECOND_FACTOR_CODE = 'incorrect_code';

/** `GET /me/second-factor`: how many recovery codes still work, never the codes. */
export const secondFactorStatusSchema = z
  .object({ recoveryCodesLeft: z.int().min(0).max(RECOVERY_CODE_COUNT) })
  .meta({ id: 'SecondFactorStatus' });

export type SecondFactorStatus = z.infer<typeof secondFactorStatusSchema>;

/** `POST /me/second-factor`: the password again, so a borrowed session cannot set one up. */
export const startSecondFactorRequestSchema = z
  .strictObject({ currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH) })
  .meta({ id: 'StartSecondFactorRequest' });

export type StartSecondFactorRequest = z.infer<typeof startSecondFactorRequestSchema>;

export const secondFactorSetupSchema = z
  .object({
    /** Base32, for typing into the app by hand. */
    secret: z.string(),
    /** `otpauth://totp/...`, for the QR code. */
    uri: z.string(),
  })
  .meta({
    id: 'SecondFactorSetup',
    description: 'Shown once. It does nothing until a code from the app confirms it.',
  });

export type SecondFactorSetup = z.infer<typeof secondFactorSetupSchema>;

/**
 * A code as people type it: 6 digits from the app or, where accepted, a recovery code. Spaces,
 * dashes and letter case do not matter. The rest is checked by the API, which answers one error
 * for every wrong code.
 */
export const secondFactorCodeRequestSchema = z
  .strictObject({ code: z.string().trim().min(1).max(40) })
  .meta({ id: 'SecondFactorCodeRequest' });

export type SecondFactorCodeRequest = z.infer<typeof secondFactorCodeRequestSchema>;

export const recoveryCodesSchema = z
  .object({ recoveryCodes: z.array(z.string()).length(RECOVERY_CODE_COUNT) })
  .meta({ id: 'RecoveryCodes', description: 'Shown once; each works once. Earlier ones stop.' });

export type RecoveryCodes = z.infer<typeof recoveryCodesSchema>;

export const secondFactorConfirmedSchema = recoveryCodesSchema
  .extend({ session: sessionSchema })
  .meta({
    id: 'SecondFactorConfirmed',
    description: "The recovery codes and this device's new session; every other one is ended.",
  });

export type SecondFactorConfirmed = z.infer<typeof secondFactorConfirmedSchema>;
