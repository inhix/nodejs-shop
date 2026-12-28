import { z } from 'zod';

import { localeSchema } from '../common/localized-text.js';
import { lineTextSchema } from '../common/text.js';

/** Roles (ADR 0013). Permissions are mapped from them in the API; this is the one list. */
export const ROLES = ['customer', 'staff', 'admin'] as const;

export const roleSchema = z.enum(ROLES).meta({ id: 'Role' });

export type Role = z.infer<typeof roleSchema>;

/** Trimmed and lower-cased, as stored; dots and `+` tags are kept (ADR 0012). */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email())
  // The document shows the pipe's input, a plain string; say it is an email (#128).
  .meta({ format: 'email' });

/** ADR 0012 / NIST SP 800-63B: length only, no composition rules. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const newPasswordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

/** A first or last name, as people type it; no control or invisible characters (#128). */
export const personNameSchema = lineTextSchema(100);

/** Letters of any Latin or Cyrillic alphabet with their accents, apostrophes, hyphens, spaces. */
const PERSON_NAME = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{M}'’ʼ‘´`\-‐‑\p{Zs}]+$/u;

/**
 * Whether a text can be a name. Names stand in emails from the shop, so they must not carry a
 * link or a phone number (#476 U4): no dots, slashes or digits.
 */
export function isPersonName(text: string): boolean {
  return PERSON_NAME.test(text) && /\p{L}/u.test(text);
}

/** A name given for a new account. A changed one is checked by the API (`PATCH /me`). */
export const newPersonNameSchema = personNameSchema
  .refine(isPersonName, 'Only letters, apostrophes, hyphens and spaces.')
  .meta({ description: 'Latin or Cyrillic letters, apostrophes, hyphens and spaces only.' });

export const userSchema = z
  .object({
    id: z.uuid(),
    email: z.email(),
    firstName: z.string(),
    lastName: z.string(),
    /** По батькові; `null` when not given (#400). */
    paternalName: z.string().nullable(),
    /** E.164; `null` when not given. Unconfirmed: only for filling in forms (#400). */
    phone: z.string().nullable(),
    role: roleSchema,
    locale: localeSchema,
    /** Whether the user proved the address is theirs (#267). Staff roles require it. */
    emailVerified: z.boolean(),
  })
  .meta({ id: 'User', description: 'The signed-in user.' });

export type User = z.infer<typeof userSchema>;

/**
 * The session a request was made with. `expiresAt` slides with use (ADR 0012), so the Next.js
 * apps read it here to keep their session cookie from ending before the session does.
 */
export const currentSessionSchema = z
  .object({
    expiresAt: z.iso.datetime(),
    /** When the session ends however active it is (staff roles); `null`: no such limit. */
    absoluteExpiresAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'CurrentSession' });

export type CurrentSession = z.infer<typeof currentSessionSchema>;

/**
 * The second factor of this session (ADR 0037). `off`: a customer, who has none.
 * `setup_required`: staff who have to set theirs up; until then staff routes answer 403
 * `second_factor_setup_required`. `required`: they answer 403 `second_factor_required` until a
 * code is entered. `verified`: it was.
 */
export const SECOND_FACTOR_STATES = ['off', 'setup_required', 'required', 'verified'] as const;

export const secondFactorStateSchema = z
  .enum(SECOND_FACTOR_STATES)
  .meta({ id: 'SecondFactorState' });

export type SecondFactorState = z.infer<typeof secondFactorStateSchema>;

export const currentUserSchema = userSchema
  .extend({ session: currentSessionSchema, secondFactor: secondFactorStateSchema })
  .meta({ id: 'CurrentUser', description: 'The signed-in user and the session of this request.' });

export type CurrentUser = z.infer<typeof currentUserSchema>;

export const registerRequestSchema = z
  .strictObject({
    email: emailSchema,
    password: newPasswordSchema,
    firstName: newPersonNameSchema,
    lastName: newPersonNameSchema,
    locale: localeSchema.default('uk'),
  })
  .meta({ id: 'RegisterRequest' });

export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const updateProfileRequestSchema = z
  .strictObject({
    firstName: personNameSchema.optional(),
    lastName: personNameSchema.optional(),
    paternalName: personNameSchema.nullable().optional(),
    /** As typed; the API stores it as +380… and accepts Ukrainian mobile numbers only (#232). */
    phone: z.string().trim().min(1).max(40).nullable().optional(),
    /** The language of emails about the account, and of the admin for staff (ADR 0054). */
    locale: localeSchema.optional(),
  })
  .meta({
    id: 'UpdateProfileRequest',
    description:
      'Fields left out stay as they are; `null` removes the patronymic or the phone. A changed name may have Latin or Cyrillic letters, apostrophes, hyphens and spaces only. Orders already placed keep their contacts.',
  });

export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

export const loginRequestSchema = z
  .strictObject({
    email: emailSchema,
    // No minimum here: a login never reveals which rules a stored password met.
    password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  })
  .meta({ id: 'LoginRequest' });

export type LoginRequest = z.infer<typeof loginRequestSchema>;

/**
 * Returned by register and login. The Next.js server keeps `token` in an httpOnly cookie and
 * sends it as `Authorization: Bearer <token>`; it never reaches the browser (ADR 0012).
 */
export const sessionSchema = z
  .object({
    token: z.string(),
    expiresAt: z.iso.datetime(),
    user: userSchema,
  })
  .meta({ id: 'Session' });

export type Session = z.infer<typeof sessionSchema>;

export const changePasswordRequestSchema = z
  .strictObject({
    currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
    newPassword: newPasswordSchema,
  })
  .meta({
    id: 'ChangePasswordRequest',
    description: 'Ends every session of the user and returns a new one for this device.',
  });

export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

/** Field error codes of the password rules, in `errors[].code` of a ValidationProblem. */
export const PASSWORD_ERROR_CODES = {
  /** The current password given to `POST /me/password` is wrong. */
  incorrect: 'incorrect_password',
  /** The new password appears in Have I Been Pwned's breached-password list. */
  breached: 'password_breached',
  /** The new password given to `POST /me/password` is the current one (#336). */
  unchanged: 'password_unchanged',
} as const;

/** `GET /me/sessions` lists at most this many, most recently used first. */
export const MAX_LISTED_SESSIONS = 50;

export const activeSessionSchema = z
  .object({
    id: z.uuid(),
    createdAt: z.iso.datetime(),
    /** When the session was last used, to within an hour. */
    lastSeenAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    userAgent: z.string().nullable(),
    /** The session this request was made with. */
    current: z.boolean(),
  })
  .meta({ id: 'ActiveSession', description: 'A device the user is signed in on.' });

export type ActiveSession = z.infer<typeof activeSessionSchema>;

export const activeSessionListSchema = z
  .object({ items: z.array(activeSessionSchema).max(MAX_LISTED_SESSIONS) })
  .meta({ id: 'ActiveSessionList' });

export type ActiveSessionList = z.infer<typeof activeSessionListSchema>;

/** `POST /auth/verify-email`: the token from the verification link (#267). */
export const verifyEmailRequestSchema = z
  .strictObject({
    token: z.string().trim().min(16).max(128),
  })
  .meta({ id: 'VerifyEmailRequest' });

export type VerifyEmailRequest = z.infer<typeof verifyEmailRequestSchema>;

/** `POST /auth/password-reset/request`: the account's email. */
export const passwordResetRequestSchema = z
  .strictObject({ email: emailSchema })
  .meta({ id: 'PasswordResetRequest' });

export type PasswordResetRequest = z.infer<typeof passwordResetRequestSchema>;

/** `POST /auth/password-reset/confirm`: the token from the reset link and the new password. */
export const passwordResetConfirmRequestSchema = z
  .strictObject({
    token: z.string().trim().min(16).max(128),
    newPassword: newPasswordSchema,
  })
  .meta({
    id: 'PasswordResetConfirmRequest',
    description: 'Sets a new password and ends every session of the user.',
  });

export type PasswordResetConfirmRequest = z.infer<typeof passwordResetConfirmRequestSchema>;
