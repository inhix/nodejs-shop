import { z } from 'zod';

import { localeSchema } from '../common/localized-text.js';

/** Roles (ADR 0013). Permissions are mapped from them in the API; this is the one list. */
export const ROLES = ['customer', 'staff', 'admin'] as const;

export const roleSchema = z.enum(ROLES).meta({ id: 'Role' });

export type Role = z.infer<typeof roleSchema>;

/** Trimmed and lower-cased, as stored; dots and `+` tags are kept (ADR 0012). */
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** ADR 0012 / NIST SP 800-63B: length only, no composition rules. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const newPasswordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

const personNameSchema = z.string().trim().min(1).max(100);

export const userSchema = z
  .object({
    id: z.uuid(),
    email: z.email(),
    firstName: z.string(),
    lastName: z.string(),
    role: roleSchema,
    locale: localeSchema,
  })
  .meta({ id: 'User', description: 'The signed-in user.' });

export type User = z.infer<typeof userSchema>;

export const registerRequestSchema = z
  .strictObject({
    email: emailSchema,
    password: newPasswordSchema,
    firstName: personNameSchema,
    lastName: personNameSchema,
    locale: localeSchema.default('uk'),
  })
  .meta({ id: 'RegisterRequest' });

export type RegisterRequest = z.infer<typeof registerRequestSchema>;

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
