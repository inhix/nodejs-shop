import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

/**
 * A verification email is due (ADR 0023, #267): at registration, or the customer asked again.
 * The user ID only: the email job asks `EmailVerificationService` for a fresh token when it sends,
 * so no raw token is ever stored in the outbox or Redis.
 */
export const userVerificationRequested = defineEvent(
  'user.verification_requested',
  z.object({ userId: z.uuid() }).strict(),
);

/**
 * A password reset email is due: someone asked for one with this account's email, or the password
 * was ended together with the second factor (`reason`, #575). The user ID only, as for
 * verification: the token is made when the email is sent and stored as a hash.
 */
export const userPasswordResetRequested = defineEvent(
  'user.password_reset_requested',
  z.object({ userId: z.uuid(), reason: z.literal('second_factor_reset').optional() }).strict(),
);

/** The audit log's `second_factor.*` actions (ADR 0037). */
export const SECOND_FACTOR_CHANGES = [
  'enabled',
  'replaced',
  'reset',
  'recovery_code_used',
  'recovery_codes_replaced',
] as const;

export type SecondFactorChange = (typeof SECOND_FACTOR_CHANGES)[number];

/**
 * Someone who knows a staff member's password entered 5 wrong codes, and the account now waits
 * (#477 V5): the shop gets an alert. The user ID only, never what was typed.
 */
export const userSecondFactorLimitReached = defineEvent(
  'user.second_factor_limit_reached',
  z.object({ userId: z.uuid() }).strict(),
);

/**
 * Many wrong passwords within an hour on one staff account, from all addresses together (#678): the
 * shop gets an alert. The user ID only, never what was typed.
 */
export const userStaffPasswordGuessed = defineEvent(
  'user.staff_password_guessed',
  z.object({ userId: z.uuid() }).strict(),
);

/** How a password was changed: in the account, or through an emailed reset link. */
export const PASSWORD_CHANGES = ['changed', 'reset'] as const;

export type PasswordChange = (typeof PASSWORD_CHANGES)[number];

/** Someone's password was changed: they get an email, in case it was not them (#588). */
export const userPasswordChanged = defineEvent(
  'user.password_changed',
  z.object({ userId: z.uuid(), change: z.enum(PASSWORD_CHANGES) }).strict(),
);

/** Someone's second factor changed or a recovery code was used: they get an email (#473). */
export const userSecondFactorChanged = defineEvent(
  'user.second_factor_changed',
  z.object({ userId: z.uuid(), change: z.enum(SECOND_FACTOR_CHANGES) }).strict(),
);
